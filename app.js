// ── Supabase keys injected by Netlify at build time via netlify/edge-functions ──
const SUPABASE_URL      = window.__ENV?.SUPABASE_URL      || '';
const SUPABASE_ANON_KEY = window.__ENV?.SUPABASE_ANON_KEY || '';
if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  document.body.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100vh;font-family:Arial;direction:rtl;background:#FFF7ED"><div style="text-align:center;padding:40px;background:#fff;border-radius:16px;box-shadow:0 4px 24px rgba(0,0,0,0.1)"><div style="font-size:48px;margin-bottom:16px">⚠️</div><h2 style="color:#C2410C;margin-bottom:8px">خطأ في الإعدادات</h2><p style="color:#64748B">متغيرات البيئة (SUPABASE_URL / SUPABASE_ANON_KEY) غير موجودة.<br>تحقق من إعدادات Netlify → Site Settings → Environment Variables</p></div></div>';
  throw new Error('Missing Supabase env vars');
}
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

let _cache = { clients:[], suppliers:[], materials:[], quarries:[], trucks:[], settings:{} };

async function q(table, options={}) {
  let req = sb.from(table).select(options.select || '*');
  if (options.eq)  for (const [k,v] of Object.entries(options.eq))  { if (v===true) req=req.eq(k,true); else if (v===false) req=req.eq(k,false); else req=req.eq(k,v); }
  if (options.neq) for (const [k,v] of Object.entries(options.neq)) req = req.neq(k,v);
  if (options.gte) for (const [k,v] of Object.entries(options.gte)) req = req.gte(k,v);
  if (options.lte) for (const [k,v] of Object.entries(options.lte)) req = req.lte(k,v);
  if (options.order) req = req.order(options.order, { ascending: options.asc !== false });
  if (options.limit) req = req.limit(options.limit);
  const { data, error } = await req;
  if (error) { console.error('Supabase error ['+table+']:', error.message, '|', error.details); toast('خطأ في تحميل البيانات: '+error.message, true); return []; }
  return data || [];
}

async function qOne(table, options={}) {
  const rows = await q(table, {...options, limit:1});
  return rows[0] || null;
}

async function ins(table, data) {
  const { data:row, error } = await sb.from(table).insert(data).select().single();
  if (error) { 
    const msg = error.message || error.details || error.hint || JSON.stringify(error);
    const detail = [error.message, error.details, error.hint, error.code].filter(Boolean).join(' | ');
    console.error('INSERT ERROR ['+table+']:', detail, '\nData:', JSON.stringify(data));
    toast('❌ خطأ حفظ ['+table+']: ' + msg, true); 
    return null; 
  }
  return row;
}

async function upd(table, data, match) {
  let req = sb.from(table).update(data);
  for (const [k,v] of Object.entries(match)) req = req.eq(k,v);
  const { error } = await req;
  if (error) { 
    console.error('UPDATE ERROR ['+table+']:', error);
    toast('❌ خطأ تعديل ['+table+']: ' + (error.message||error.details||JSON.stringify(error)), true); 
    return false; 
  }
  return true;
}

// NOTE: Run this SQL in Supabase if deduction_price column doesn't exist:
// ALTER TABLE loading_receipts ADD COLUMN IF NOT EXISTS deduction_price numeric(12,2) DEFAULT 0;

// NOTE: Run this SQL to allow extra items (receipt_id = null) in invoice_items:
// ALTER TABLE invoice_items ALTER COLUMN receipt_id DROP NOT NULL;
//
// NOTE: Run this SQL to store material name for extra items:
// ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS material_id bigint REFERENCES materials(id);

// NOTE: Run this SQL in Supabase to create supplier_payments table:
// CREATE TABLE IF NOT EXISTS supplier_payments (
//   id bigserial PRIMARY KEY,
//   supplier_id bigint REFERENCES suppliers(id),
//   payment_date date NOT NULL,
//   payment_type text DEFAULT 'cash',
//   amount numeric(12,2) NOT NULL,
//   reference_number text,
//   notes text,
//   is_active boolean DEFAULT true,
//   created_at timestamptz DEFAULT now()
// );

async function initDB() {
  try {
    document.getElementById('db-status').textContent = '⏳ جاري الاتصال...';
    const { error } = await sb.from('app_settings').select('key').limit(1);
    if (error) throw error;
    document.getElementById('db-status').textContent = '✅ متصل بـ Supabase';
    await loadAllDropdowns();
    await updateSidebarBranding();
    await checkLoginRequired();
    refreshDashboard();
  } catch(e) {
    document.getElementById('db-status').textContent = '❌ فشل الاتصال — تحقق من الـ API Key';
    console.error(e);
  }
}

async function getSetting(key, def='') {
  if (_cache.settings[key] !== undefined) return _cache.settings[key];
  const r = await qOne('app_settings', { eq:{key} });
  _cache.settings[key] = r?.value ?? def;
  return _cache.settings[key];
}

async function setSetting(key, value) {
  _cache.settings[key] = value;
  await sb.from('app_settings').upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' });
}

async function hashPassword(pass) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pass));
  return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,'0')).join('');
}

let currentUser = null;

async function checkLoginRequired() {
  const enabled = await getSetting('login_enabled', '0');
  if (enabled !== '1') {
    currentUser = { role:'admin', fullname:'المدير', username:'admin' };
    applyPermissions(); updateTopbarUser(); return;
  }
  showLoginScreen();
}

async function showLoginScreen() {
  const co   = await getSetting('company_name', '');
  const logo = await getSetting('company_logo', '');
  if (co)   document.getElementById('login-company-name').textContent = co;
  if (logo) {
    document.getElementById('login-logo').style.display = 'none';
    const img = document.getElementById('login-logo-img');
    img.src = logo; img.style.display = 'block';
  }
  document.getElementById('login-screen').style.display = 'flex';
}

async function doLogin() {
  const uname = document.getElementById('login-username').value.trim();
  const pass  = document.getElementById('login-password').value;
  if (!uname || !pass) { showLoginError(); return; }
  const hash = await hashPassword(pass);
  const user = await qOne('app_users', { eq:{ username:uname, status:'active', is_active:true } });
  if (!user || user.password_hash !== hash) { showLoginError(); return; }
  currentUser = user;
  await sb.from('app_users').update({ last_login: new Date().toISOString() }).eq('id', user.id);
  document.getElementById('login-screen').style.display = 'none';
  document.getElementById('login-error').style.display  = 'none';
  applyPermissions(); updateTopbarUser();
  const timeout = parseInt(await getSetting('session_timeout','0'));
  if (timeout > 0) setTimeout(() => { currentUser = null; showLoginScreen(); }, timeout * 60 * 1000);
  refreshDashboard();
}

function showLoginError() {
  document.getElementById('login-error').style.display = 'block';
  document.getElementById('login-password').value = '';
}

function updateTopbarUser() {
  if (!currentUser) return;
  const roleLabels = {admin:'مدير',supervisor:'مشرف',data_entry:'مدخل بيانات',accountant:'محاسب',viewer:'مشاهد'};
  let el = document.getElementById('topbar-user-info');
  if (!el) {
    el = document.createElement('div'); el.id = 'topbar-user-info';
    el.style.cssText = 'font-size:12px;color:var(--muted);display:flex;flex-direction:column;align-items:flex-end';
    document.querySelector('.topbar-actions').prepend(el);
  }
  el.innerHTML = `<span style="font-weight:600;color:var(--earth)">👤 ${currentUser.fullname}</span>
    <span>${roleLabels[currentUser.role]||currentUser.role}</span>`;
}

const ALL_PERMISSIONS = [
  {key:'receipts',label:'ايصالات التعتيق'},{key:'invoices',label:'المستخلصات'},
  {key:'clients',label:'العملاء'},{key:'sites',label:'المواقع'},
  {key:'suppliers',label:'الموردون'},{key:'trucks',label:'السيارات'},
  {key:'materials',label:'الخامات'},{key:'quarries',label:'الكسارات'},
  {key:'expenses',label:'المصروفات'},{key:'reports',label:'التقارير'},
  {key:'accounts',label:'الحسابات'},{key:'settings',label:'الإعدادات'},
];
const ROLE_PERMISSIONS = {
  admin:      ALL_PERMISSIONS.map(p=>p.key),
  supervisor: ['receipts','invoices','clients','sites','suppliers','trucks','materials','quarries','expenses','reports','accounts'],
  data_entry: ['receipts'], accountant: ['invoices','expenses','reports','accounts'], viewer: ['reports','accounts'],
};

function getUserPermissions(user) {
  if (user?.permissions) { try { return JSON.parse(user.permissions); } catch(e) {} }
  return ROLE_PERMISSIONS[user?.role] || [];
}

function applyPermissions() {
  if (!currentUser) return;
  const perms = getUserPermissions(currentUser);
  const navMap = {
    receipts:'receipts', invoices:'invoices', clients:'clients', sites:'sites',
    suppliers:'suppliers', trucks:'trucks', materials:'materials', quarries:'quarries',
    expenses:'expenses', reports:'reports', accounts:['client-account','supplier-account'], settings:'settings'
  };
  document.querySelectorAll('.nav-item').forEach(n => {
    const m = (n.getAttribute('onclick')||'').match(/navigate\('([^']+)'\)/);
    if (!m) return;
    const page = m[1]; let allowed = false;
    for (const [key, pages] of Object.entries(navMap)) {
      const pgs = Array.isArray(pages) ? pages : [pages];
      if (pgs.includes(page)) { allowed = perms.includes(key); break; }
    }
    n.style.display = allowed ? '' : 'none';
  });
}

function fmt(n) { return parseFloat(n||0).toLocaleString('ar-EG',{minimumFractionDigits:2,maximumFractionDigits:2}); }
function today() { return new Date().toISOString().split('T')[0]; }
function supplyLabel(t) { return t==='transport_only'?'نولون فقط':t==='full_supply'?'شامل':t==='material_only'?'حجر فقط':t==='stone_transport'?'حجر + مشال':'—'; }
function supplyBadge(t) { return t==='transport_only'?'badge-teal':t==='full_supply'?'badge-success':t==='material_only'?'badge-gold':t==='stone_transport'?'badge-rust':'badge-muted'; }

function resetForm(formId) {
  document.getElementById(formId).reset();
  const el = document.getElementById(formId.replace('-form','') + '-id');
  if (el) el.value = '';
}

function populateSelect(selectId, rows, valueField, labelFn, addEmpty=true) {
  const sel = document.getElementById(selectId); if (!sel) return;
  const val = sel.value;
  sel.innerHTML = addEmpty ? '<option value="">-- اختر --</option>' : '';
  rows.forEach(r => { const o=document.createElement('option'); o.value=r[valueField]; o.textContent=labelFn(r); sel.appendChild(o); });
  if (val) sel.value = val;
}

function toast(msg, isError=false) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.style.background = isError ? 'var(--danger)' : 'var(--earth)';
  t.classList.add('show'); setTimeout(() => t.classList.remove('show'), isError ? 6000 : 2800);
}

function openModal(id) { const m=document.getElementById(id); if(!m) return; m.classList.add('open'); m.querySelector('input,select')?.focus(); }
function closeModal(id) { const m=document.getElementById(id); if(m) m.classList.remove('open'); }
document.addEventListener('click', e => { if (e.target.classList?.contains('modal-overlay') && e.target.id) closeModal(e.target.id); });

let _currentPage = 'dashboard';

function navigate(page) {
  // resolve any queued navigation from stub
  window._pendingNav = null;
  _currentPage = page;
  // close mobile sidebar on navigation
  if (window.innerWidth <= 768) closeSidebar();
  // clear settings cache to ensure fresh data on every page visit
  _cache.settings = {};
  document.querySelectorAll('.page').forEach(p=>p.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(n=>n.classList.remove('active'));
  document.getElementById('page-'+page)?.classList.add('active');
  const titles = {
    dashboard:['لوحة التحكم','نظرة عامة على العمليات'], receipts:['ايصالات التعتيق','إدارة وإدخال الايصالات'],
    clients:['العملاء','إدارة بيانات العملاء'], sites:['المواقع','إدارة المواقع وأسعار التوريد'],
    suppliers:['الموردون','أصحاب السيارات'], trucks:['السيارات','جرارات ومقطورات'],
    materials:['الخامات','أنواع مواد البناء'], quarries:['الكسارات والمحاجر','مصادر الخامات'],
    invoices:['المستخلصات','الفواتير'], 'quarry-ledger':['حساب الكسارة','تتبع الكميات'],
    expenses:['المصروفات','متابعة المصاريف'], reports:['التقارير','تقارير وكشوف حسابية'],
    'client-account':['حساب العملاء','كشف حساب مفصل'], 'supplier-account':['حساب الموردين','مستحقات النولون'],
    settings:['الإعدادات','إعدادات النظام'],
  };
  const [title, sub] = titles[page] || [page,''];
  document.getElementById('page-title').textContent    = title;
  document.getElementById('page-subtitle').textContent = sub;
  // إظهار/إخفاء زرار الرجوع للداشبورد
  const backBtn = document.getElementById('back-to-dash-btn');
  if (backBtn) backBtn.classList.toggle('hidden', page === 'dashboard');
  event?.target?.closest('.nav-item')?.classList.add('active');
  if (page==='dashboard') refreshDashboard();
  else if (page==='receipts') { loadAllDropdowns(); renderReceipts(); }
  else if (page==='clients') { loadAllDropdowns(); renderClients(); }
  else if (page==='sites') { loadAllDropdowns(); populateSiteClientFilter(); renderSites(); }
  else if (page==='suppliers') { loadAllDropdowns(); renderSuppliers(); }
  else if (page==='trucks') { loadAllDropdowns(); renderTrucks(); }
  else if (page==='materials') { loadAllDropdowns(); renderMaterials(); }
  else if (page==='quarries') { loadAllDropdowns(); renderQuarries(); }
  else if (page==='invoices') { loadAllDropdowns(); renderInvoices(); }
  else if (page==='quarry-ledger') { loadAllDropdowns(); populateLedgerFilter(); renderQuarryLedger(); }
  else if (page==='expenses') { loadAllDropdowns(); renderExpenses(); }
  else if (page==='reports') { loadAllDropdowns(); populateReportDropdowns(); }
  else if (page==='client-account') { loadAllDropdowns(); populateClientAccountDropdowns(); caCurrentTab='receipts'; }
  else if (page==='supplier-account') { loadAllDropdowns(); populateSupplierAccountDropdowns(); saCurrentTab='trips'; }
  else if (page==='settings') loadSettingsPage();
}

async function loadAllDropdowns() {
  [_cache.clients, _cache.suppliers, _cache.materials, _cache.quarries] = await Promise.all([
    q('clients',   {eq:{is_active:true}, order:'name'}),
    q('suppliers', {eq:{is_active:true}, order:'name'}),
    q('materials', {eq:{is_active:true}, order:'name'}),
    q('quarries',  {eq:{is_active:true}, order:'name'}),
  ]);
  const {data:trucks} = await sb.from('trucks')
    .select('id,tractor_plate,trailer_plate,cubic_capacity,suppliers(name),supplier_id')
    .eq('is_active',true).order('tractor_plate');
  _cache.trucks = trucks||[];
  // populate tractor datalist
  const dl=document.getElementById('r-tractor-list');
  if(dl){dl.innerHTML='';_cache.trucks.forEach(t=>{const o=document.createElement('option');o.value=t.tractor_plate;o.dataset.id=t.id;dl.appendChild(o);});}
  // populate supplier select in receipt modal
  const supSel=document.getElementById('r-supplier-sel');
  if(supSel){supSel.innerHTML='<option value="">-- اختر المورد --</option>';_cache.suppliers.forEach(s=>{const o=document.createElement('option');o.value=s.id;o.textContent=s.name;supSel.appendChild(o);});}
  ['r-client','inv-client','rpt-client','rpt-client2','inv-filter-client'].forEach(id => populateSelect(id,_cache.clients,'id',r=>r.name));
  populateSelect('site-client',_cache.clients,'id',r=>r.name);
  populateSelect('r-material', _cache.materials,'id',r=>r.name);
  populateSelect('r-quarry',   _cache.quarries, 'id',r=>r.name);
  populateSelect('truck-supplier',_cache.suppliers,'id',r=>r.name);
  populateSelect('expense-supplier',[{id:'',name:'-- بدون مورد --'},..._cache.suppliers],'id',r=>r.name,false);
}

async function loadSitesForClient(clientSelId, siteSelId) {
  const cid = document.getElementById(clientSelId)?.value; if (!cid) return;
  const sites = await q('sites', {eq:{client_id:parseInt(cid),is_active:true}, order:'name'});
  populateSelect(siteSelId, sites, 'id', r=>r.name);
}

// ── Dashboard helpers ──
function dashSetPeriod(period) {
  const t = today();
  const d = new Date(t);
  let from = '', to = t;
  if (period === 'today') { from = t; to = t; }
  else if (period === 'week') {
    const day = d.getDay(); // 0=sun
    const diff = d.getDate() - day + (day===0?-6:1);
    from = new Date(d.setDate(diff)).toISOString().split('T')[0]; to = t;
  } else if (period === 'month') {
    from = t.substring(0,7)+'-01'; to = t;
  } else if (period === 'year') {
    from = t.substring(0,4)+'-01-01'; to = t;
  } else if (period === 'all') {
    from = ''; to = '';
  }
  const fromEl = document.getElementById('dash-from');
  const toEl   = document.getElementById('dash-to');
  if (fromEl) fromEl.value = from;
  if (toEl)   toEl.value   = to;
  refreshDashboard();
}

function dashRange() {
  const from = document.getElementById('dash-from')?.value || '';
  const to   = document.getElementById('dash-to')?.value   || '';
  return { from, to };
}

function dashApplyRange(req, field='loading_date') {
  const { from, to } = dashRange();
  if (from) req = req.gte(field, from);
  if (to)   req = req.lte(field, to);
  return req;
}

function dashBar(val, max, color) {
  const pct = max > 0 ? Math.max(4, Math.round((val/max)*100)) : 0;
  return `<div style="background:var(--sand-d);border-radius:4px;height:8px;overflow:hidden;flex:1">
    <div style="width:${pct}%;height:100%;background:${color};border-radius:4px;transition:width .4s"></div>
  </div>`;
}

async function refreshDashboard() {
  const { from, to } = dashRange();
  // Period label
  const label = (!from && !to) ? 'كل الفترات' : (from===to && from) ? from : `${from||'البداية'} ← ${to||'الآن'}`;
  const labelEl = document.getElementById('dash-period-label');
  if (labelEl) labelEl.textContent = label;

  try {
  // ── Run all queries in parallel ──
  let recQ = sb.from('loading_receipts')
    .select('id,receipt_number,loading_date,entry_date,is_billed,supply_type,gross_cubic,deduction,deduction_price,transport_price,material_price,is_pending_cubic,clients(id,name),sites(name),materials(id,name),trucks(supplier_id,tractor_plate,trailer_plate,suppliers(id,name))')
    .eq('is_active',true).order('id',{ascending:false});
  recQ = dashApplyRange(recQ, 'loading_date');

  let invQ = sb.from('invoices').select('id,status,subtotal,discount,tax_rate,paid_amount').eq('is_active',true);
  invQ = dashApplyRange(invQ, 'issue_date');

  let expQ = sb.from('expenses').select('id,expense_date,category,description,amount').eq('is_active',true).order('id',{ascending:false});
  expQ = dashApplyRange(expQ, 'expense_date');

  const [
    { data: recs },
    { data: unbilledRecs },
    { data: invoices },
    { data: expData },
    { data: allInvoices },
    { data: allRecForSup },
    { data: allSitePrices },
    { data: allSuppliersForBal },
    { data: allClientsForBal },
    { data: allIncompleteRecs },
    { data: allSupPayments },
  ] = await Promise.all([
    recQ,
    // الإيصالات غير المستخلصة (كل الوقت) مع بيانات الموقع والخامة لحساب سعر البيع
    sb.from('loading_receipts')
      .select('id,gross_cubic,deduction,deduction_price,transport_price,material_price,supply_type,site_id,loading_date,materials(id,name),sites(name),clients(name)')
      .eq('is_active',true).eq('is_billed',false),
    invQ,
    expQ,
    sb.from('invoices').select('subtotal,discount,tax_rate,paid_amount').eq('is_active',true).neq('status','cancelled'),
    sb.from('loading_receipts').select('gross_cubic,deduction,deduction_price,transport_price,trucks(suppliers(id,name))').eq('is_active',true),
    // أسعار البيع لكل المواقع
    sb.from('site_material_prices')
      .select('site_id,material_id,supply_type,effective_date,selling_transport_price,selling_material_price,transport_price,material_price')
      .order('effective_date',{ascending:false}),
    // الموردون مع الرصيد الافتتاحي
    sb.from('suppliers').select('id,name,opening_balance').eq('is_active',true),
    // العملاء مع الرصيد الافتتاحي
    sb.from('clients').select('id,opening_balance').eq('is_active',true),
    // إيصالات ناقصة — كمية صفر أو سعر شراء النقل والخامة كلاهما صفر (كل الوقت)
    sb.from('loading_receipts')
      .select('id,receipt_number,loading_date,supply_type,gross_cubic,deduction,transport_price,material_price,clients(id,name),sites(name),materials(id,name),trucks(tractor_plate,trailer_plate,suppliers(name))')
      .eq('is_active',true)
      .or('gross_cubic.eq.0,and(transport_price.eq.0,material_price.eq.0)')
      .order('id',{ascending:false}),
    // آخر المدفوعات والعهد للموردين
    sb.from('supplier_payments')
      .select('id,payment_date,payment_type,amount,reference_number,notes,suppliers(name)')
      .eq('is_active',true)
      .order('payment_date',{ascending:false})
      .order('id',{ascending:false})
      .limit(20),
  ]);

  const rows    = recs    || [];
  const invRows = invoices || [];
  const expRows = expData  || [];
  const unbilledAll = unbilledRecs || [];
  const priceMap = allSitePrices || [];

  // دالة تجيب سعر البيع لإيصال معين
  function getUnbilledSellPrice(r) {
    const recs2 = priceMap.filter(p =>
      String(p.site_id)===String(r.site_id) &&
      String(p.material_id)===String(r.materials?.id||0) &&
      p.supply_type===r.supply_type &&
      (p.effective_date||'9999') <= (r.loading_date||'9999')
    );
    if (recs2.length) {
      recs2.sort((a,b)=>(b.effective_date||'').localeCompare(a.effective_date||''));
      const p = recs2[0];
      const sT = parseFloat(p.selling_transport_price)||0;
      const sM = parseFloat(p.selling_material_price)||0;
      if (sT>0||sM>0) return {t:sT,m:sM};
    }
    // fallback: سعر الشراء من الإيصال
    return {t:parseFloat(r.transport_price)||0,m:parseFloat(r.material_price)||0};
  }

  // ── إجمالي الإيصالات غير المستخلصة بسعر البيع ──
  const unbilledAmount = unbilledAll.reduce((s,r)=>{
    const net=( r.gross_cubic||0)-(r.deduction||0);
    const dedAmt=(r.deduction||0)*(r.deduction_price||0);
    const sp=getUnbilledSellPrice(r);
    return s+(net*(sp.t+sp.m))-dedAmt;
  },0);

  // ── Client balance: مستحق من العملاء حسب المستخلصات
  //    = مجموع الأرصدة الافتتاحية للعملاء + صافي المستخلصات (بعد الخصم والضريبة) - المدفوعات ──
  const totalClientsOpening = (allClientsForBal||[]).reduce((s,c)=>s+parseFloat(c.opening_balance||0),0);
  const totalInvoiced = (allInvoices||[]).reduce((s,i)=>s+((i.subtotal||0)-(i.discount||0))*(1-((i.tax_rate||0)/100)),0);
  const totalPaid     = (allInvoices||[]).reduce((s,i)=>s+(i.paid_amount||0),0);
  const clientBalance = totalClientsOpening + totalInvoiced - totalPaid;

  // ── إيصالات ناقصة — من الـ query المباشرة (كل الوقت) ──
  window._incompleteRows = allIncompleteRecs || [];

  // ── Supplier balance — try supplier_payments table, fallback to 0 ──
  const totalTransport = (allRecForSup||[]).reduce((s,r)=>{
    const net=(r.gross_cubic||0)-(r.deduction||0);
    const dedAmt=(r.deduction||0)*(r.deduction_price||0);
    return s+(net*(r.transport_price||0))-dedAmt;
  },0);
  let totalSupPaid = 0;
  try {
    const { data: spData } = await sb.from('supplier_payments').select('amount').eq('is_active',true);
    totalSupPaid = (spData||[]).reduce((s,p)=>s+(p.amount||0),0);
  } catch(e) { /* جدول supplier_payments غير موجود */ }
  const supplierBalance = totalTransport - totalSupPaid;

  // ── Compute period aggregates ──
  const totalCubic = rows.reduce((s,r)=>s+(r.gross_cubic-r.deduction),0);

  // التكلفة = إيصالات بسعر الشراء (المورد)
  const totalCost  = rows.reduce((s,r)=>{
    const net=r.gross_cubic-r.deduction; const dedAmt=(r.deduction||0)*(r.deduction_price||0);
    return s+(net*(r.transport_price+r.material_price))-dedAmt;
  },0);

  // الإيرادات = من المستخلصات الصادرة في الفترة (بسعر البيع للعميل)
  const totalRevenue = invRows.reduce((s,i)=>s+((i.subtotal||0)-(i.discount||0))*(1-(i.tax_rate||0)/100),0);

  // الهامش = الإيرادات - التكلفة (فقط لو في فواتير)
  const totalMargin  = totalRevenue > 0 ? totalRevenue - totalCost : 0;

  const totalExp = expRows.reduce((s,e)=>s+(e.amount||0),0);

  // ── إيصالات ناقصة (تحت التكعيب أو بدون سعر) — من كل الإيصالات النشطة ──
  // الشرط: كمية = 0 أو (سعر شراء النقل = 0 AND سعر شراء الخامة = 0) بغض النظر عن نوع التوريد
  const incompleteRows = rows.filter(r => {
    const zeroCubic = (r.gross_cubic || 0) === 0;
    const zeroPrice = (r.transport_price || 0) === 0 && (r.material_price || 0) === 0;
    const pendingCubic = !!r.is_pending_cubic;
    return zeroCubic || zeroPrice || pendingCubic;
  });
  // حفظ البيانات عشان الـ modal يستخدمها بدون ما يعمل query جديدة
  window._incompleteRows = incompleteRows;

  // تحديث الكارت
  const incCount = incompleteRows.length;
  document.getElementById('stat-incomplete-count').textContent = incCount;
  const incSubEl = document.getElementById('stat-incomplete-sub');
  if (incSubEl) {
    const zeroCubicCount = incompleteRows.filter(r => (r.gross_cubic||0) === 0 || r.is_pending_cubic).length;
    const zeroPriceCount = incompleteRows.filter(r => (r.transport_price||0)===0 && (r.material_price||0)===0).length;
    const parts = [];
    if (zeroCubicCount > 0) parts.push(`${zeroCubicCount} تحت التكعيب`);
    if (zeroPriceCount > 0) parts.push(`${zeroPriceCount} بدون سعر`);
    incSubEl.textContent = parts.length ? parts.join(' · ') : 'لا يوجد';
  }
  // لون الكارت: أحمر لو في إيصالات، رمادي لو مفيش
  const incCard = document.getElementById('stat-incomplete-card');
  if (incCard) {
    incCard.style.borderColor = incCount > 0 ? 'var(--danger)' : 'var(--stone)';
    incCard.querySelector('.stat-value').style.color = incCount > 0 ? 'var(--danger)' : 'var(--stone)';
  }

  // ── KPI Cards ──
  document.getElementById('stat-receipts-count').textContent = rows.length;
  document.getElementById('stat-receipts-sub').textContent   = `${rows.filter(r=>r.is_billed).length} مُفوترة`;
  document.getElementById('stat-total-cubic').textContent    = fmt(totalCubic);

  // تكلفة ايصالات التعتيق = totalCost (بسعر الشراء)
  document.getElementById('stat-total-revenue').textContent  = fmt(totalCost);
  const revSub = document.getElementById('stat-revenue-sub');
  if (revSub) revSub.textContent = `جنيه (بسعر الشراء) — ${rows.length} إيصال`;

  // تسليمات بدون مستخلص
  document.getElementById('stat-unbilled-amount').textContent = fmt(unbilledAmount);
  document.getElementById('stat-unbilled-count').textContent  = unbilledAll.length;
  const unbilledSubEl = document.getElementById('stat-unbilled-sub');
  if (unbilledSubEl) {
    const hasSellPrices = priceMap.some(p=>(p.selling_transport_price||0)>0||(p.selling_material_price||0)>0);
    unbilledSubEl.innerHTML = `جنيه — <span id="stat-unbilled-count">${unbilledAll.length}</span> إيصال${!hasSellPrices?' <span style="color:var(--danger);font-size:10px">(بسعر الشراء)</span>':''}`;
  }


  // مستحق من العملاء حسب المستخلصات
  document.getElementById('stat-client-balance').textContent = fmt(clientBalance);
  const clientBalSubEl = document.getElementById('stat-client-balance-sub');
  if (clientBalSubEl) {
    const parts2 = [];
    if (totalClientsOpening !== 0) parts2.push(`افتتاحي: ${fmt(totalClientsOpening)}`);
    parts2.push(`مستخلصات: ${fmt(totalInvoiced)}`);
    parts2.push(`مدفوع: ${fmt(totalPaid)}`);
    clientBalSubEl.textContent = parts2.join(' | ') + ' ج';
  }

  document.getElementById('stat-expenses-total').textContent   = fmt(totalExp);

  // ── Supplier Balances per supplier (all time) ──
  // نستخدم allRecForSup المجلوب مسبقاً (يحتوي على trucks(suppliers(id,name)))
  const allRecSupFull = allRecForSup;
  const { data: allSupPayFull } = await sb.from('supplier_payments')
    .select('supplier_id,amount').eq('is_active',true).then(r=>r).catch(()=>({data:[]}));

  // opening_balance map
  const supOpeningMap = {};
  (allSuppliersForBal||[]).forEach(s => { supOpeningMap[s.id] = parseFloat(s.opening_balance||0); });

  const supBalMap = {};
  (allRecSupFull||[]).forEach(r => {
    const sid  = r.trucks?.suppliers?.id;
    const name = r.trucks?.suppliers?.name;
    if (!sid) return;
    if (!supBalMap[sid]) supBalMap[sid] = { name, earned:0, paid:0, opening: supOpeningMap[sid]||0 };
    const net = (r.gross_cubic||0)-(r.deduction||0);
    const dedAmt = (r.deduction||0)*(r.deduction_price||0);
    supBalMap[sid].earned += (net*(r.transport_price||0)) - dedAmt;
  });
  (allSuppliersForBal||[]).forEach(sup => {
    if (!supBalMap[sup.id]) supBalMap[sup.id] = { name: sup.name, earned:0, paid:0, opening: parseFloat(sup.opening_balance||0) };
  });
  (allSupPayFull||[]).forEach(p => {
    if (!supBalMap[p.supplier_id]) {
      const sup = (allSuppliersForBal||[]).find(x=>x.id==p.supplier_id);
      if (sup) supBalMap[p.supplier_id] = { name: sup.name, earned:0, paid:0, opening: parseFloat(sup.opening_balance||0) };
    }
    if (supBalMap[p.supplier_id]) supBalMap[p.supplier_id].paid += (p.amount||0);
  });

  // الرصيد = رصيد افتتاحي + نولون - مدفوع (مطابق لكشف الحساب)
  const supBalList = Object.values(supBalMap)
    .map(s => ({...s, balance: (s.opening||0) + s.earned - s.paid}))
    .filter(s => s.balance > 0)
    .sort((a,b) => b.balance - a.balance);

  // ── مستحقات الموردين في الكارت = مجموع أرصدة الموردين الفعلية (يشمل الرصيد الافتتاحي) ──
  const totalSupplierBalance = supBalList.reduce((s, x) => s + x.balance, 0);
  document.getElementById('stat-supplier-balance').textContent = fmt(totalSupplierBalance);

  document.getElementById('dash-supplier-balances').innerHTML = supBalList.length
    ? `<div style="display:flex;flex-direction:column;gap:8px">
        ${supBalList.map(s => {
          const pos = s.balance >= 0;
          const col = pos ? 'var(--teal)' : 'var(--success)';
          const lbl = pos ? 'مستحق له' : 'دائن';
          return `<div style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;background:var(--sand);border-radius:8px;border-right:3px solid ${col}">
            <span style="font-size:13px;font-weight:600;color:var(--earth)">🚛 ${s.name}</span>
            <div style="text-align:left">
              <div style="font-size:15px;font-weight:800;color:${col};line-height:1.1">${fmt(Math.abs(s.balance))} ج</div>
              <div style="font-size:10px;color:${col};font-weight:600">${lbl}</div>
            </div>
          </div>`;
        }).join('')}
      </div>`
    : '<div style="text-align:center;padding:20px;color:var(--muted)">لا يوجد موردون بمستحقات أو دفعات مسجلة</div>';

  // ── تسليمات بدون مستخلص مجمّعة حسب العميل ──
  const unbilledByClient = {};
  unbilledAll.forEach(r => {
    const cid   = r.clients?.name || 'غير محدد';
    const sname = r.sites?.name   || '—';
    const key   = cid;
    if (!unbilledByClient[key]) unbilledByClient[key] = { client: cid, sites: {}, count: 0, amount: 0 };
    const net    = (r.gross_cubic||0) - (r.deduction||0);
    const dedAmt = (r.deduction||0)*(r.deduction_price||0);
    const sp     = getUnbilledSellPrice(r);
    const amt    = (net*(sp.t+sp.m)) - dedAmt;
    unbilledByClient[key].count++;
    unbilledByClient[key].amount += amt;
    if (!unbilledByClient[key].sites[sname]) unbilledByClient[key].sites[sname] = { count:0, amount:0 };
    unbilledByClient[key].sites[sname].count  += 1;
    unbilledByClient[key].sites[sname].amount += amt;
  });

  const ubList = Object.values(unbilledByClient).sort((a,b) => b.amount - a.amount);
  const ubMax  = ubList[0]?.amount || 1;

  document.getElementById('dash-unbilled-by-client').innerHTML = ubList.length
    ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px">
        ${ubList.map(c => {
          const sitesHtml = Object.entries(c.sites).map(([sname, sv]) =>
            `<div style="display:flex;justify-content:space-between;font-size:11px;padding:3px 0;border-bottom:1px dashed var(--sand-d)">
              <span style="color:var(--muted)">📍 ${sname}</span>
              <span><strong style="color:var(--rust)">${fmt(sv.amount)}</strong> ج — ${sv.count} إيصال</span>
            </div>`
          ).join('');
          const pct = ubMax > 0 ? Math.max(5, Math.round((c.amount/ubMax)*100)) : 0;
          return `<div style="background:var(--sand);border-radius:10px;padding:12px;border-right:4px solid var(--rust)">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
              <span style="font-weight:700;font-size:13px;color:var(--earth)">👤 ${c.client}</span>
              <span style="font-size:15px;font-weight:800;color:var(--rust)">${fmt(c.amount)} ج</span>
            </div>
            <div style="background:var(--sand-d);border-radius:4px;height:6px;margin-bottom:8px;overflow:hidden">
              <div style="width:${pct}%;height:100%;background:var(--rust);border-radius:4px"></div>
            </div>
            <div style="font-size:11px;color:var(--muted);margin-bottom:6px">${c.count} إيصال غير مستخلص</div>
            ${sitesHtml}
          </div>`;
        }).join('')}
      </div>`
    : '<div style="text-align:center;padding:20px;color:var(--success);font-weight:600">✅ جميع الإيصالات مستخلصة</div>';



  // ── Invoices Status ──
  const statusLabels={draft:'مسودة',sent:'مُرسلة',partial:'جزئي',paid:'مدفوعة',cancelled:'ملغية'};
  const statusColors={draft:'var(--muted)',sent:'var(--teal)',partial:'var(--gold)',paid:'var(--success)',cancelled:'var(--danger)'};
  const statusMap={};
  invRows.forEach(i=>{ const s=i.status||'draft'; if(!statusMap[s])statusMap[s]={label:statusLabels[s]||s,color:statusColors[s]||'var(--muted)',count:0,total:0}; statusMap[s].count++; statusMap[s].total+=((i.subtotal||0)-(i.discount||0))*(1-(i.tax_rate||0)/100); });
  const maxInvCount = Math.max(...Object.values(statusMap).map(s=>s.count),1);
  document.getElementById('dash-invoices-status').innerHTML = Object.keys(statusMap).length
    ? Object.entries(statusMap).map(([,s])=>`
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;padding:10px;background:var(--sand);border-radius:8px">
        <span style="width:12px;height:12px;border-radius:50%;background:${s.color};flex-shrink:0"></span>
        <span style="font-size:13px;font-weight:500;flex:1;color:var(--earth)">${s.label}</span>
        <span class="badge" style="background:${s.color}22;color:${s.color}">${s.count}</span>
        <span style="font-size:12px;font-weight:600;color:var(--ink)">${fmt(s.total)} ج</span>
      </div>`).join('')
    : '<div style="text-align:center;color:var(--muted);padding:20px">لا توجد فواتير في الفترة</div>';

  // ── Recent Expenses ──
  const catColors={'نولون':'var(--teal)','إصلاحات':'var(--gold)','رواتب':'var(--rust)','مصاريف إدارية':'var(--stone)','أخرى':'var(--muted)'};
  document.getElementById('dash-recent-expenses').innerHTML = expRows.length
    ? expRows.slice(0,6).map(e=>`
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;padding:8px 10px;border:1px solid var(--sand-d);border-radius:8px">
        <div style="flex:1">
          <div style="font-size:13px;font-weight:500;color:var(--earth)">${e.description}</div>
          <div style="font-size:11px;color:var(--muted)">${e.expense_date} · <span style="color:${catColors[e.category]||'var(--muted)'}">● ${e.category}</span></div>
        </div>
        <span style="font-size:14px;font-weight:700;color:var(--danger)">${fmt(e.amount)} ج</span>
      </div>`).join('')
    : '<div style="text-align:center;color:var(--muted);padding:20px">لا توجد مصروفات في الفترة</div>';

  // ── آخر المدفوعات والعهد للموردين ──
  const supPayRows = allSupPayments || [];
  const supPayTbody = document.getElementById('dash-supplier-payments-tbody');
  const supPayFooter = document.getElementById('dash-supplier-payments-footer');
  const typePayLabels = { cash: 'نقدية', custody: 'عهدة', bank_transfer: 'تحويل بنكي' };
  const typePayColors = { cash: 'background:#CFFAFE;color:#0891B2', custody: 'background:#FEF3C7;color:#B45309', bank_transfer: 'background:#E0E7FF;color:#4338CA' };
  if (supPayTbody) {
    if (!supPayRows.length) {
      supPayTbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:24px;color:var(--muted)">لا توجد مدفوعات مسجلة بعد</td></tr>';
      if (supPayFooter) supPayFooter.style.display = 'none';
    } else {
      supPayTbody.innerHTML = supPayRows.map(p => {
        const typeStyle = typePayColors[p.payment_type] || 'background:var(--sand-d);color:var(--stone-d)';
        const typeLabel = typePayLabels[p.payment_type] || p.payment_type;
        const note = [p.reference_number, p.notes].filter(Boolean).join(' — ') || '—';
        return `<tr>
          <td class="td-muted" style="white-space:nowrap">${p.payment_date}</td>
          <td style="font-weight:600;color:var(--earth)">${p.suppliers?.name || '—'}</td>
          <td style="text-align:center"><span style="font-size:11px;font-weight:700;padding:2px 9px;border-radius:12px;${typeStyle}">${typeLabel}</span></td>
          <td style="text-align:center;font-weight:700;color:var(--success)">${fmt(p.amount)} ج</td>
          <td class="td-muted" style="font-size:12px">${note}</td>
        </tr>`;
      }).join('');
      // Footer totals
      const totalCash     = supPayRows.filter(p=>p.payment_type==='cash').reduce((s,p)=>s+(p.amount||0),0);
      const totalCustody  = supPayRows.filter(p=>p.payment_type==='custody').reduce((s,p)=>s+(p.amount||0),0);
      const totalTransfer = supPayRows.filter(p=>p.payment_type==='bank_transfer').reduce((s,p)=>s+(p.amount||0),0);
      const totalAll      = supPayRows.reduce((s,p)=>s+(p.amount||0),0);
      const countEl = document.getElementById('dash-sup-pay-count');
      if (countEl) countEl.textContent = `آخر ${supPayRows.length} عملية صرف`;
      const setEl = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = fmt(val); };
      setEl('dash-sup-pay-cash', totalCash);
      setEl('dash-sup-pay-custody', totalCustody);
      setEl('dash-sup-pay-transfer', totalTransfer);
      setEl('dash-sup-pay-total', totalAll);
      if (supPayFooter) supPayFooter.style.display = 'flex';
    }
  }

  // ── Recent Receipts Table ──
  const tbody = document.getElementById('dashboard-recent-tbody');
  if (!rows.length) { tbody.innerHTML='<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--muted)">لا توجد إيصالات في هذه الفترة.</td></tr>'; return; }
  tbody.innerHTML = rows.slice(0,15).map(r => {
    const net=(r.gross_cubic||0)-(r.deduction||0), dedAmt=(r.deduction||0)*(r.deduction_price||0);
    const total=(net*((r.transport_price||0)+(r.material_price||0)))-dedAmt;
    return `<tr>
      <td><strong>${r.receipt_number}</strong></td>
      <td class="td-muted">${r.loading_date}</td>
      <td>${r.clients?.name||''}<br><span class="td-muted" style="font-size:11px">${r.sites?.name||''}</span></td>
      <td>${r.materials?.name||''}</td>
      <td><span class="badge ${supplyBadge(r.supply_type)}">${supplyLabel(r.supply_type)}</span></td>
      <td style="font-weight:600;color:var(--teal)">${fmt(net)}</td>
      <td><strong style="color:var(--stone-d)">${fmt(total)}</strong><br><span style="font-size:9px;color:var(--muted)">تكلفة</span></td>
      <td><span class="badge ${r.is_billed?'badge-success':'badge-gold'}">${r.is_billed?'مُفوترة':'غير مُفوترة'}</span></td>
    </tr>`;
  }).join('');

  } catch(err) {
    console.error('Dashboard error:', err);
    toast('❌ خطأ في تحميل لوحة التحكم: ' + err.message, true);
  }
}

async function renderReceipts() {
  const search  = document.getElementById('receipts-search').value.toLowerCase();
  const truckF  = document.getElementById('receipts-truck-filter').value.toLowerCase();
  const dateF   = document.getElementById('receipts-date-filter').value;
  const checkedTypes = [...document.querySelectorAll('.type-cb:checked')].map(c => c.value);

  let req = sb.from('loading_receipts').select(`id,receipt_number,loading_date,entry_date,supply_type,water_bond_number,aging_location,gross_cubic,deduction,deduction_price,deduction_reason,transport_price,material_price,is_billed,is_pending_cubic,notes,clients(name),sites(name),trucks(tractor_plate,trailer_plate,cubic_capacity,suppliers(name)),materials(name),quarries(name)`).eq('is_active',true).order('id',{ascending:false});
  if (dateF) req = req.eq('entry_date', dateF);
  let {data:rows} = await req; rows = rows||[];

  // فلتر النوع بالـ checkboxes (لو مفيش محدد = كل الأنواع)
  if (checkedTypes.length) rows = rows.filter(r => checkedTypes.includes(r.supply_type));

  // فلتر البحث النصي
  if (search) rows = rows.filter(r =>
    r.receipt_number?.toLowerCase().includes(search) ||
    r.clients?.name?.toLowerCase().includes(search) ||
    r.sites?.name?.toLowerCase().includes(search) ||
    r.materials?.name?.toLowerCase().includes(search) ||
    r.trucks?.suppliers?.name?.toLowerCase().includes(search)
  );

  // فلتر رقم السيارة / التريلة
  if (truckF) rows = rows.filter(r =>
    r.trucks?.tractor_plate?.toLowerCase().includes(truckF) ||
    r.trucks?.trailer_plate?.toLowerCase().includes(truckF)
  );
  document.getElementById('receipts-count').textContent=rows.length+' إيصال';
  const container=document.getElementById('receipts-tbody');
  if (!rows.length){container.innerHTML='<div style="text-align:center;padding:40px;color:var(--muted)">لا توجد نتائج</div>';return;}
  container.innerHTML=rows.map((r,i)=>{
    const net=r.gross_cubic-r.deduction;
    const dedAmount=(r.deduction||0)*(r.deduction_price||0);
    const total=(net*r.transport_price)-dedAmount+(net*r.material_price);
    const badgeCls=supplyBadge(r.supply_type);
    const badgeLbl=supplyLabel(r.supply_type);
    const isPending = !r.gross_cubic || r.gross_cubic === 0 || r.is_pending_cubic;
    return `
    <div style="background:${isPending?'#fffbeb':'var(--white)'};border:1.5px solid ${isPending?'#f59e0b':'var(--sand-d)'};border-radius:12px;overflow:hidden;box-shadow:0 1px 6px rgba(44,35,24,.07)">
      <!-- Card Header Row -->
      <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 16px;background:${isPending?'#fef3c7':'#fdf8f2'};border-bottom:1px solid ${isPending?'#fcd34d':'var(--sand-d)'};gap:12px;flex-wrap:wrap">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <input type="checkbox" class="bulk-select-cb" data-id="${r.id}" onclick="updateBulkCount()" style="display:none;width:18px;height:18px;cursor:pointer;accent-color:var(--danger)">
          <span style="font-size:12px;color:var(--muted);font-weight:500">#${i+1}</span>
          <strong style="font-size:15px;color:var(--earth)">${r.receipt_number}</strong>
          <span class="badge ${badgeCls}">${badgeLbl}</span>
          ${isPending?'<span class="badge" style="background:#f59e0b;color:#fff">⏳ تحت التكعيب</span>':''}
          ${r.is_billed?'<span class="badge badge-success">✓ مُفوتر</span>':'<span class="badge badge-muted">غير مُفوتر</span>'}
        </div>
        <div style="display:flex;align-items:center;gap:8px">
          <button class="btn btn-ghost btn-sm" onclick="editReceipt(${r.id})">✏️ تعديل</button>
          <button class="btn btn-ghost btn-sm" style="color:var(--danger)" onclick="deleteReceipt(${r.id})">🗑</button>
        </div>
      </div>

      <!-- Card Body: 3-column grid -->
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:0;border-bottom:1px solid var(--sand-d)">

        <!-- Col 1: Client / Site / Dates -->
        <div style="padding:12px 16px;border-left:1px solid var(--sand-d)">
          <div style="font-size:10px;font-weight:700;letter-spacing:.8px;color:var(--stone);text-transform:uppercase;margin-bottom:8px">العميل والموقع</div>
          <div style="margin-bottom:5px">
            <span style="font-size:11px;color:var(--muted)">العميل: </span>
            <span style="font-size:13px;font-weight:600;color:var(--earth)">${r.clients?.name||'—'}</span>
          </div>
          <div style="margin-bottom:5px">
            <span style="font-size:11px;color:var(--muted)">الموقع: </span>
            <span style="font-size:13px;color:var(--ink)">${r.sites?.name||'—'}</span>
          </div>
          <div style="margin-bottom:5px">
            <span style="font-size:11px;color:var(--muted)">📅 تحميل: </span>
            <span style="font-size:12px;color:var(--ink)">${r.loading_date}</span>
          </div>
          <div>
            <span style="font-size:11px;color:var(--muted)">📝 إدخال: </span>
            <span style="font-size:12px;color:var(--muted)">${r.entry_date}</span>
          </div>
        </div>

        <!-- Col 2: Truck / Supplier / Quarry -->
        <div style="padding:12px 16px;border-left:1px solid var(--sand-d)">
          <div style="font-size:10px;font-weight:700;letter-spacing:.8px;color:var(--stone);text-transform:uppercase;margin-bottom:8px">السيارة والمورد</div>
          <div style="margin-bottom:5px">
            <span style="font-size:11px;color:var(--muted)">🚜 الجرار: </span>
            <span style="font-size:13px;font-weight:600;color:var(--earth)">${r.trucks?.tractor_plate||'—'}</span>
          </div>
          <div style="margin-bottom:5px">
            <span style="font-size:11px;color:var(--muted)">المقطورة: </span>
            <span style="font-size:12px;color:var(--ink)">${r.trucks?.trailer_plate||'—'}</span>
          </div>
          <div style="margin-bottom:5px">
            <span style="font-size:11px;color:var(--muted)">🏢 المورد: </span>
            <span style="font-size:13px;font-weight:600;color:var(--teal)">${r.trucks?.suppliers?.name||'—'}</span>
          </div>
          <div style="margin-bottom:5px">
            <span style="font-size:11px;color:var(--muted)">🪨 الخامة: </span>
            <span style="font-size:12px;color:var(--ink)">${r.materials?.name||'—'}</span>
          </div>
          ${r.quarries?.name?`<div><span style="font-size:11px;color:var(--muted)">⛏️ الكسارة: </span><span style="font-size:12px;color:var(--ink)">${r.quarries.name}</span></div>`:''}
          ${r.aging_location?`<div style="margin-top:4px"><span style="font-size:11px;color:var(--muted)">📦 تعتيق: </span><span style="font-size:12px;color:var(--ink)">${r.aging_location}</span></div>`:''}
        </div>

        <!-- Col 3: Quantities & Prices -->
        <div style="padding:12px 16px">
          <div style="font-size:10px;font-weight:700;letter-spacing:.8px;color:var(--stone);text-transform:uppercase;margin-bottom:8px">الكميات والأسعار</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:8px">
            <div style="background:var(--sand);border-radius:7px;padding:7px 10px;text-align:center">
              <div style="font-size:10px;color:var(--muted)">قبل الخصم</div>
              <div style="font-size:14px;font-weight:700;color:var(--ink)">${fmt(r.gross_cubic)}</div>
              <div style="font-size:10px;color:var(--muted)">م³</div>
            </div>
            <div style="background:${r.deduction>0?'#fde8e8':'var(--sand)'};border-radius:7px;padding:7px 10px;text-align:center">
              <div style="font-size:10px;color:var(--muted)">الخصم</div>
              <div style="font-size:14px;font-weight:700;color:${r.deduction>0?'var(--danger)':'var(--muted)'}">${fmt(r.deduction)} م³</div>
              ${r.deduction_price>0?`<div style="font-size:10px;color:var(--danger)">× ${fmt(r.deduction_price)} = <strong>${fmt(r.deduction*r.deduction_price)} جنيه</strong></div>`:`<div style="font-size:10px;color:var(--muted)">${r.deduction_reason||''}</div>`}
            </div>
          </div>
          <div style="display:grid;grid-template-columns:${r.supply_type==='stone_transport'?'1fr 1fr 1fr':'1fr 1fr'};gap:5px;margin-bottom:6px">
            <div style="text-align:center">
              <div style="font-size:10px;color:var(--muted)">صافي م³</div>
              <div style="font-size:13px;font-weight:700;color:var(--teal)">${fmt(net)}</div>
            </div>
            ${r.supply_type==='full_supply'
              ? `<div style="text-align:center">
                  <div style="font-size:10px;color:var(--muted)">سعر شامل/م³</div>
                  <div style="font-size:13px;font-weight:700;color:var(--success)">${fmt(r.transport_price)}</div>
                </div>`
              : r.supply_type==='transport_only'
              ? `<div style="text-align:center">
                  <div style="font-size:10px;color:var(--muted)">سعر النقل/م³</div>
                  <div style="font-size:13px;font-weight:600;color:var(--teal)">${fmt(r.transport_price)}</div>
                </div>`
              : r.supply_type==='material_only'
              ? `<div style="text-align:center">
                  <div style="font-size:10px;color:var(--muted)">سعر الحجر/م³</div>
                  <div style="font-size:13px;font-weight:600;color:var(--gold)">${fmt(r.material_price)}</div>
                </div>`
              : `<div style="text-align:center">
                  <div style="font-size:10px;color:var(--muted)">سعر المشال</div>
                  <div style="font-size:12px;font-weight:600;color:var(--ink)">${fmt(r.transport_price)}</div>
                </div>
                <div style="text-align:center">
                  <div style="font-size:10px;color:var(--muted)">سعر الحجر</div>
                  <div style="font-size:12px;font-weight:600;color:var(--ink)">${fmt(r.material_price)}</div>
                </div>`
            }
          </div>
          <div style="background:linear-gradient(135deg,var(--rust),var(--rust-d));border-radius:8px;padding:8px 12px;text-align:center">
            <div style="font-size:10px;color:rgba(255,255,255,.75)">إجمالي النقلة</div>
            <div style="font-size:18px;font-weight:800;color:#fff">${fmt(total)} <span style="font-size:11px;font-weight:400">جنيه</span></div>
          </div>
          ${r.water_bond_number?`<div style="margin-top:6px;font-size:11px;color:var(--muted)">💧 بون مائي: ${r.water_bond_number}</div>`:''}
          ${r.notes?`<div style="margin-top:4px;font-size:11px;color:var(--muted)">📌 ${r.notes}</div>`:''}
        </div>

      </div>
    </div>`;
  }).join('');
}

function resetReceiptForm() {
  resetForm('receipt-form');
  document.getElementById('receipt-id').value='';
  document.getElementById('r-entry-date').value=today();
  document.getElementById('r-loading-date').value=today();
  document.getElementById('r-deduction').value='0';
  document.getElementById('r-deduction-price').value='0';
  document.getElementById('r-transport-price').value='0';
  document.getElementById('r-material-price').value='0';
  document.getElementById('r-total-preview').textContent='0.00';
  const netEl=document.getElementById('r-net-preview'); if(netEl) netEl.textContent='0.00';
  document.getElementById('r-tractor-input').value='';
  document.getElementById('r-truck').value='';
  document.getElementById('r-trailer-display').value='';
  const supSel=document.getElementById('r-supplier-sel');
  if(supSel) supSel.value='';
  document.getElementById('r-supplier-id').value='';
  document.getElementById('r-gross').value='';
  const pcCb=document.getElementById('r-pending-cubic');
  if(pcCb){pcCb.checked=false;togglePendingCubic();}
  document.getElementById('receipt-modal-title').textContent='إضافة ايصال تحميل جديد';
  loadAllDropdowns();
}

function onTractorInput(val) {
  const truck = _cache.trucks.find(t=>t.tractor_plate===val);
  if (truck) {
    document.getElementById('r-truck').value = truck.id;
    document.getElementById('r-trailer-display').value = truck.trailer_plate||'';
    const supSel=document.getElementById('r-supplier-sel');
    if(supSel) supSel.value = truck.supplier_id||'';
    document.getElementById('r-supplier-id').value = truck.supplier_id||'';
    // auto-fill gross cubic from truck capacity
    const grossEl = document.getElementById('r-gross');
    if (!grossEl.value || parseFloat(grossEl.value)===0) {
      grossEl.value = truck.cubic_capacity||'';
    }
    calcReceiptTotal();
  } else {
    document.getElementById('r-truck').value = '';
    document.getElementById('r-trailer-display').value = '';
    const supSel=document.getElementById('r-supplier-sel');
    if(supSel) supSel.value = '';
    document.getElementById('r-supplier-id').value = '';
  }
}

function onSupplierChange(supplierId) {
  document.getElementById('r-supplier-id').value = supplierId;
}


function calcReceiptTotal() {
  const gross    = parseFloat(document.getElementById('r-gross').value)||0;
  const ded      = parseFloat(document.getElementById('r-deduction').value)||0;
  const dedPrice = parseFloat(document.getElementById('r-deduction-price').value)||0;
  const tp       = parseFloat(document.getElementById('r-transport-price').value)||0;
  const mp       = parseFloat(document.getElementById('r-material-price').value)||0;

  const net          = gross - ded;                               // صافي م³
  const dedAmount    = ded * dedPrice;                            // مبلغ الخصم = خصم م³ × سعر متر الخصم
  const grossTotal   = gross * (tp + mp);                         // إجمالي بدون خصم (للعرض)
  const netTotal     = (net * tp) - dedAmount + (net * mp);       // (صافي × سعر النقل) − مبلغ الخصم + (صافي × سعر الخامة)

  const netEl = document.getElementById('r-net-preview');
  if(netEl) netEl.textContent = fmt(net);

  const dedTotalEl = document.getElementById('r-deduction-total');
  if(dedTotalEl) dedTotalEl.textContent = fmt(dedAmount);

  const grossTotalEl = document.getElementById('r-gross-total-preview');
  if(grossTotalEl) grossTotalEl.textContent = fmt(grossTotal);

  document.getElementById('r-total-preview').textContent = fmt(netTotal);
}

function toggleSupplyFields() {
  const type=document.getElementById('r-supply-type').value;
  if(!type) return;
  const matPriceField=document.getElementById('r-material-price-field');
  const quarryField=document.getElementById('r-quarry-field');
  if(type==='transport_only'){
    // نولون فقط: سعر نقل فقط، لا خامة
    matPriceField.style.opacity='0.4';
    matPriceField.style.pointerEvents='none';
    document.getElementById('r-material-price').value='0';
    quarryField.style.opacity='0.5';
  } else if(type==='material_only'){
    // حجر فقط: سعر الخامة فقط، لا نقل
    matPriceField.style.opacity='1';
    matPriceField.style.pointerEvents='';
    document.getElementById('r-transport-price').value='0';
    quarryField.style.opacity='1';
  } else if(type==='full_supply'){
    // شامل: سعر واحد شامل (يُخزن في transport_price)
    matPriceField.style.opacity='0.4';
    matPriceField.style.pointerEvents='none';
    document.getElementById('r-material-price').value='0';
    quarryField.style.opacity='0.7';
    // تغيير label حقل سعر النقل
    const tLabel=document.querySelector('label[for="r-transport-price"]');
    if(tLabel) tLabel.textContent='السعر الشامل (للمتر) *';
  } else if(type==='stone_transport'){
    // حجر + مشال: سعرين منفصلين
    matPriceField.style.opacity='1';
    matPriceField.style.pointerEvents='';
    quarryField.style.opacity='1';
  }
  // إعادة label سعر النقل للأنواع الأخرى
  if(type!=='full_supply'){
    const tLabel=document.querySelector('label[for="r-transport-price"]');
    if(tLabel) tLabel.textContent='سعر النقل (للمتر) *';
  }
  loadPriceForSite();
  calcReceiptTotal();
}

async function loadPriceForSite() {
  const siteId=document.getElementById('r-site').value;
  const matId=document.getElementById('r-material').value;
  const type=document.getElementById('r-supply-type').value;
  if (!siteId||!matId) return;
  const loadingDate=document.getElementById('r-loading-date').value||today();
  const {data}=await sb.from('site_material_prices').select('transport_price,material_price')
    .eq('site_id',parseInt(siteId)).eq('material_id',parseInt(matId)).eq('supply_type',type)
    .lte('effective_date',loadingDate).order('effective_date',{ascending:false}).limit(1);
  if (data?.[0]) {
    document.getElementById('r-transport-price').value=data[0].transport_price||0;
    document.getElementById('r-material-price').value=data[0].material_price||0;
    calcReceiptTotal(); toast('✅ تم تحميل السعر المحفوظ للموقع');
  }
}

function togglePendingCubic() {
  const cb = document.getElementById('r-pending-cubic');
  const hint = document.getElementById('r-pending-cubic-hint');
  const grossInput = document.getElementById('r-gross');
  if (cb.checked) {
    hint.style.display = 'inline';
    grossInput.placeholder = 'كمية مؤقتة (اختياري)';
    grossInput.removeAttribute('required');
  } else {
    hint.style.display = 'none';
    grossInput.placeholder = 'يُملأ تلقائياً من تكعيب الجرار';
    grossInput.setAttribute('required', '');
  }
}

async function saveReceipt(e) {
  e.preventDefault();
  const id=document.getElementById('receipt-id').value;
  const truckId=parseInt(document.getElementById('r-truck').value)||null;
  if(!truckId){toast('يرجى اختيار رقم جرار صحيح من القائمة',true);return;}
  const supplierId=parseInt(document.getElementById('r-supplier-sel')?.value||document.getElementById('r-supplier-id').value)||null;
  if (!document.getElementById('r-client').value) { toast('يرجى اختيار العميل', true); return; }
  if (!document.getElementById('r-site').value) { toast('يرجى اختيار الموقع', true); return; }
  if (!document.getElementById('r-supply-type').value) { toast('يرجى اختيار نوع التوريد', true); return; }
  if (!document.getElementById('r-material').value) { toast('يرجى اختيار الخامة', true); return; }
  if (!document.getElementById('r-gross').value && !document.getElementById('r-pending-cubic').checked) { toast('يرجى إدخال الكمية', true); return; }

  const isPendingCubic = document.getElementById('r-pending-cubic').checked;
  const data={
    receipt_number:document.getElementById('r-number').value,
    loading_date:document.getElementById('r-loading-date').value,
    entry_date:document.getElementById('r-entry-date').value,
    client_id:parseInt(document.getElementById('r-client').value),
    site_id:parseInt(document.getElementById('r-site').value),
    truck_id:truckId,
    material_id:parseInt(document.getElementById('r-material').value),
    quarry_id:parseInt(document.getElementById('r-quarry').value)||null,
    supply_type:document.getElementById('r-supply-type').value,
    water_bond_number:document.getElementById('r-water-bond').value||null,
    aging_location:document.getElementById('r-aging-location')?.value||null,
    gross_cubic:parseFloat(document.getElementById('r-gross').value)||0,
    deduction:parseFloat(document.getElementById('r-deduction').value)||0,
    deduction_price:parseFloat(document.getElementById('r-deduction-price').value)||0,
    deduction_reason:document.getElementById('r-deduction-reason').value||null,
    transport_price:parseFloat(document.getElementById('r-transport-price').value)||0,
    material_price:parseFloat(document.getElementById('r-material-price').value)||0,
    notes:document.getElementById('r-notes').value||null,
    is_pending_cubic: isPendingCubic,
  };

  // ── فحص التكرار: نفس رقم الإيصال + نفس الموقع ──
  const { data: dupRows } = await sb.from('loading_receipts')
    .select('id,receipt_number,loading_date,gross_cubic,clients(name),sites(name)')
    .eq('receipt_number', data.receipt_number)
    .eq('site_id', data.site_id)
    .eq('is_active', true);

  // استثناء الإيصال الحالي في حالة التعديل
  const dups = (dupRows||[]).filter(r => !id || String(r.id) !== String(id));

  if (dups.length > 0) {
    const dup = dups[0];
    // عرض مودال التنبيه
    document.getElementById('dup-warning-modal')?.remove();
    const siteName  = document.getElementById('r-site').options[document.getElementById('r-site').selectedIndex]?.text || '';
    const m = document.createElement('div');
    m.className = 'modal-overlay open';
    m.id = 'dup-warning-modal';
    m.style.zIndex = '9999';
    m.innerHTML = `<div class="modal" style="max-width:460px">
      <div class="modal-header" style="background:#FEF3C7;border-bottom:2px solid #F59E0B">
        <span class="modal-title" style="color:#92400E">⚠️ تنبيه — رقم إيصال مكرر</span>
      </div>
      <div class="modal-body">
        <div style="background:#FEF3C7;border:1.5px solid #F59E0B;border-radius:8px;padding:14px;margin-bottom:16px">
          <div style="font-size:13px;color:#92400E;font-weight:600;margin-bottom:8px">
            يوجد إيصال بنفس الرقم لنفس الموقع مسبقاً:
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;font-size:12px">
            <div><span style="color:var(--muted)">رقم الإيصال:</span> <strong>${dup.receipt_number}</strong></div>
            <div><span style="color:var(--muted)">الموقع:</span> <strong>${dup.sites?.name||siteName}</strong></div>
            <div><span style="color:var(--muted)">تاريخ التحميل:</span> <strong>${dup.loading_date||'—'}</strong></div>
            <div><span style="color:var(--muted)">الكمية:</span> <strong>${fmt(dup.gross_cubic)} م³</strong></div>
            <div><span style="color:var(--muted)">العميل:</span> <strong>${dup.clients?.name||'—'}</strong></div>
          </div>
        </div>
        <div style="font-size:13px;color:var(--ink);margin-bottom:4px">اختر كيف تريد المتابعة:</div>
      </div>
      <div style="padding:0 20px 20px;display:flex;flex-direction:column;gap:8px">
        <button class="btn" style="background:#EF4444;color:#fff;justify-content:flex-start;gap:10px;padding:10px 16px"
          onclick="_dupSaveForce()">
          💾 <span><strong>حفظ برقم معدل تلقائياً</strong> — مثلاً ${data.receipt_number}-أ</span>
        </button>
        <button class="btn" style="background:var(--teal);color:#fff;justify-content:flex-start;gap:10px;padding:10px 16px"
          onclick="document.getElementById('dup-warning-modal').remove(); document.getElementById('r-number').focus()">
          ✏️ <span><strong>تعديل الرقم</strong> — ارجع وغيّر رقم الإيصال</span>
        </button>
        <button class="btn btn-secondary" style="justify-content:flex-start;gap:10px;padding:10px 16px"
          onclick="document.getElementById('dup-warning-modal').remove(); closeModal('receipt-modal')">
          ✕ <span><strong>إلغاء</strong> — إغلاق بدون حفظ</span>
        </button>
      </div>
    </div>`;
    m.onclick = e => { if (e.target === m) m.remove(); };
    document.body.appendChild(m);

    // حفظ البيانات مؤقتاً للاستخدام عند الضغط على "حفظ كما هو"
    window._pendingReceiptData = { data, id };
    return;
  }

  await _doSaveReceipt(data, id);
}

// حفظ إجباري بعد تأكيد المستخدم رغم التكرار
// بما أن قاعدة البيانات عندها unique constraint على (receipt_number, site_id)
// نضيف suffix تلقائي للرقم حتى يمر الـ constraint
async function _dupSaveForce() {
  document.getElementById('dup-warning-modal')?.remove();
  const { data, id } = window._pendingReceiptData || {};
  if (!data) return;

  if (!id) {
    // إيصال جديد — نجد suffix مناسب (أ، ب، ج، ... أو -2، -3، ...)
    const baseNum = data.receipt_number;
    let finalNum  = baseNum;
    const suffixes = ['أ','ب','ج','د','هـ','و','ز','2','3','4','5'];
    for (const s of suffixes) {
      const candidate = baseNum + '-' + s;
      const { data: check } = await sb.from('loading_receipts')
        .select('id').eq('receipt_number', candidate).eq('site_id', data.site_id).eq('is_active', true);
      if (!check || check.length === 0) { finalNum = candidate; break; }
    }
    data.receipt_number = finalNum;
    // تحديث حقل الرقم في الفورم كمان
    const numEl = document.getElementById('r-number');
    if (numEl) numEl.value = finalNum;
    toast(`💡 تم تعديل الرقم تلقائياً إلى: ${finalNum}`);
  }

  await _doSaveReceipt(data, id);
}

async function _doSaveReceipt(data, id) {
  // ── تحديث المورد على السيارة لو اتغير ──
  const supplierId = parseInt(document.getElementById('r-supplier-sel')?.value || document.getElementById('r-supplier-id')?.value) || null;
  if (data.truck_id && supplierId) {
    await sb.from('trucks').update({ supplier_id: supplierId }).eq('id', data.truck_id);
    _cache.trucks = []; // invalidate cache عشان يتحدث في الشاشة
  }

  if (id) {
    await upd('loading_receipts', data, {id: parseInt(id)});
    toast('✅ تم تحديث الايصال');
  } else {
    const row = await ins('loading_receipts', data);
    if (row && data.supply_type==='material_only' && data.quarry_id) {
      const net = data.gross_cubic - data.deduction;
      await ins('quarry_ledger',{quarry_id:data.quarry_id,material_id:data.material_id,receipt_id:row.id,quantity:net,unit_price:data.material_price,entry_date:data.entry_date});
    }
    toast('✅ تم حفظ الايصال بنجاح');
  }
  closeModal('receipt-modal');
  renderReceipts();
  refreshDashboard();
}

async function editReceipt(id) {
  const r=await qOne('loading_receipts',{eq:{id}}); if (!r) return;
  document.getElementById('receipt-id').value=r.id;
  document.getElementById('receipt-modal-title').textContent='تعديل الايصال';
  await loadAllDropdowns();
  setTimeout(async()=>{
    document.getElementById('r-number').value=r.receipt_number;
    document.getElementById('r-loading-date').value=r.loading_date;
    document.getElementById('r-entry-date').value=r.entry_date;
    document.getElementById('r-supply-type').value=r.supply_type;
    document.getElementById('r-client').value=r.client_id;
    await loadSitesForClient('r-client','r-site');
    setTimeout(()=>{
      document.getElementById('r-site').value=r.site_id;
      document.getElementById('r-material').value=r.material_id;
      document.getElementById('r-quarry').value=r.quarry_id||'';
      // truck fields
      const truck=_cache.trucks.find(t=>t.id===r.truck_id);
      document.getElementById('r-truck').value=r.truck_id||'';
      document.getElementById('r-tractor-input').value=truck?.tractor_plate||'';
      document.getElementById('r-trailer-display').value=truck?.trailer_plate||'';
      const supSel=document.getElementById('r-supplier-sel');
      if(supSel) supSel.value=truck?.supplier_id||r.supplier_id||'';
      document.getElementById('r-supplier-id').value=truck?.supplier_id||r.supplier_id||'';
      document.getElementById('r-water-bond').value=r.water_bond_number||'';
      document.getElementById('r-aging-location').value=r.aging_location||'';
      document.getElementById('r-gross').value=r.gross_cubic;
      document.getElementById('r-deduction').value=r.deduction;
      document.getElementById('r-deduction-price').value=r.deduction_price||0;
      document.getElementById('r-deduction-reason').value=r.deduction_reason||'';
      document.getElementById('r-transport-price').value=r.transport_price;
      document.getElementById('r-material-price').value=r.material_price;
      document.getElementById('r-notes').value=r.notes||'';
      const pcCb2=document.getElementById('r-pending-cubic');
      if(pcCb2){pcCb2.checked=!!(r.is_pending_cubic);togglePendingCubic();}
      calcReceiptTotal();
    },100);
  },100);
  openModal('receipt-modal');
}

// ── Quick-add helpers from within receipt modal ──

function _quickModal(id, title, bodyHtml, onSave) {
  document.getElementById('qm-'+id)?.remove();
  const m = document.createElement('div');
  m.className = 'modal-overlay open';
  m.id = 'qm-'+id;
  m.style.zIndex = '9999';
  m.innerHTML = `<div class="modal" style="max-width:420px">
    <div class="modal-header">
      <span class="modal-title">${title}</span>
      <button class="modal-close" onclick="document.getElementById('qm-${id}').remove()">✕</button>
    </div>
    <div class="modal-body" style="display:flex;flex-direction:column;gap:12px">${bodyHtml}</div>
    <div style="padding:12px 20px;display:flex;gap:8px">
      <button class="btn btn-primary" style="flex:1" onclick="_qmSave_${id}()">💾 حفظ وإضافة</button>
      <button class="btn btn-secondary" onclick="document.getElementById('qm-${id}').remove()">إلغاء</button>
    </div>
  </div>`;
  m.onclick = e => { if (e.target === m) m.remove(); };
  document.body.appendChild(m);
  window['_qmSave_'+id] = onSave;
  // focus أول حقل
  setTimeout(() => m.querySelector('input')?.focus(), 100);
}

function _qmField(id, label, type='text', placeholder='', required=true) {
  return `<div>
    <label style="font-size:12px;color:var(--muted);display:block;margin-bottom:4px">${label}${required?' *':''}</label>
    <input id="qm-f-${id}" type="${type}" placeholder="${placeholder}"
      style="width:100%;border:1.5px solid var(--sand-d);border-radius:8px;padding:8px 12px;font-family:inherit;font-size:13px;box-sizing:border-box">
  </div>`;
}

function _qmVal(id) { return (document.getElementById('qm-f-'+id)?.value||'').trim(); }

// ── إضافة كسارة ──
function quickAddQuarry() {
  _quickModal('quarry','⛏️ إضافة كسارة / محجر جديد',
    _qmField('qname','الاسم','text','مثال: كسارة النيل') +
    `<div>
      <label style="font-size:12px;color:var(--muted);display:block;margin-bottom:4px">النوع *</label>
      <select id="qm-f-qtype" style="width:100%;border:1.5px solid var(--sand-d);border-radius:8px;padding:8px 12px;font-family:inherit;font-size:13px">
        <option value="كسارة">كسارة</option>
        <option value="محجر">محجر</option>
      </select>
    </div>` +
    _qmField('qloc','الموقع (اختياري)','text','المحافظة / المنطقة', false),
    async () => {
      const name = _qmVal('qname');
      if (!name) { toast('⚠️ أدخل اسم الكسارة', true); return; }
      const type = document.getElementById('qm-f-qtype')?.value || 'كسارة';
      const loc  = _qmVal('qloc');
      const rec  = { name, type, ...(loc ? {location: loc} : {}) };
      const { error } = await sb.from('quarries').insert(rec);
      if (error) { toast('❌ خطأ: ' + error.message, true); return; }
      document.getElementById('qm-quarry')?.remove();
      await loadAllDropdowns();
      const opt = Array.from(document.getElementById('r-quarry').options).find(o=>o.text===name);
      if (opt) document.getElementById('r-quarry').value = opt.value;
      toast('✅ تمت إضافة الكسارة: ' + name);
    }
  );
}

// ── إضافة خامة ──
function quickAddMaterial() {
  _quickModal('material','🪨 إضافة خامة جديدة',
    _qmField('mname','اسم الخامة','text','مثال: رمل ناعم') +
    _qmField('munit','الوحدة','text','م³', false),
    async () => {
      const name = _qmVal('mname');
      if (!name) { toast('⚠️ أدخل اسم الخامة', true); return; }
      const unit = _qmVal('munit') || 'م³';
      const { error } = await sb.from('materials').insert({ name, unit });
      if (error) { toast('❌ خطأ: ' + error.message, true); return; }
      document.getElementById('qm-material')?.remove();
      await loadAllDropdowns();
      const opt = Array.from(document.getElementById('r-material').options).find(o=>o.text===name);
      if (opt) { document.getElementById('r-material').value = opt.value; loadPriceForSite(); }
      toast('✅ تمت إضافة الخامة: ' + name);
    }
  );
}

// ── إضافة مورد جديد ──
function quickAddSupplier() {
  _quickModal('supplier','👤 إضافة مورد جديد',
    _qmField('sname','الاسم','text','اسم المورد / صاحب السيارة') +
    _qmField('sphone','الهاتف (اختياري)','text','', false) +
    _qmField('snotes','ملاحظات (اختياري)','text','', false),
    async () => {
      const name = _qmVal('sname');
      if (!name) { toast('⚠️ أدخل اسم المورد', true); return; }
      const phone = _qmVal('sphone'), notes = _qmVal('snotes');
      const rec = { name, ...(phone?{phone}:{}), ...(notes?{notes}:{}) };
      const { error, data } = await sb.from('suppliers').insert(rec).select('id,name').single();
      if (error) { toast('❌ خطأ: ' + error.message, true); return; }
      document.getElementById('qm-supplier')?.remove();
      await loadAllDropdowns();
      // تحديث قائمة الموردين في فورم الشاحنة لو مفتوح
      const supSel = document.getElementById('qm-f-tsupplier');
      if (supSel && data) {
        const op = new Option(data.name, data.id); supSel.appendChild(op); supSel.value = data.id;
      }
      toast('✅ تمت إضافة المورد: ' + name);
    }
  );
}

// ── إضافة سيارة جديدة ──
async function quickAddTruck() {
  // بناء قائمة الموردين
  const sups = _cache.suppliers || [];
  const supOptions = sups.map(s=>`<option value="${s.id}">${s.name}</option>`).join('');

  _quickModal('truck','🚛 إضافة سيارة جديدة',
    `<div>
      <label style="font-size:12px;color:var(--muted);display:block;margin-bottom:4px">المورد *</label>
      <div style="display:flex;gap:6px;align-items:center">
        <select id="qm-f-tsupplier" style="flex:1;border:1.5px solid var(--sand-d);border-radius:8px;padding:8px 12px;font-family:inherit;font-size:13px">
          <option value="">-- اختر المورد --</option>
          ${supOptions}
        </select>
        <button type="button" onclick="quickAddSupplier()" style="background:var(--sand);border:1.5px solid var(--sand-d);border-radius:8px;padding:7px 10px;cursor:pointer;font-size:13px;white-space:nowrap" title="إضافة مورد جديد">＋ مورد</button>
      </div>
    </div>` +
    _qmField('ttractor','رقم الجرار (التراكتور)','text','مثال: أ ب ج 1234') +
    _qmField('ttrailer','رقم المقطورة','text','مثال: م ن س 5678', false) +
    _qmField('tcap','السعة بالمتر المكعب','number','مثال: 14', false),
    async () => {
      const supId    = document.getElementById('qm-f-tsupplier')?.value;
      const tractor  = _qmVal('ttractor');
      const trailer  = _qmVal('ttrailer');
      const cap      = _qmVal('tcap');
      if (!supId)   { toast('⚠️ اختر المورد', true); return; }
      if (!tractor) { toast('⚠️ أدخل رقم الجرار', true); return; }
      const rec = {
        supplier_id:    parseInt(supId),
        tractor_plate:  tractor,
        ...(trailer ? {trailer_plate: trailer} : {}),
        ...(cap     ? {cubic_capacity: parseFloat(cap)} : {}),
      };
      const { error, data } = await sb.from('trucks').insert(rec).select('id,tractor_plate,trailer_plate,cubic_capacity').single();
      if (error) { toast('❌ خطأ: ' + error.message, true); return; }
      document.getElementById('qm-truck')?.remove();
      await loadAllDropdowns();
      // اختيار السيارة الجديدة في الإيصال تلقائياً
      const truckSel = document.getElementById('r-truck');
      if (truckSel && data) {
        const label = data.tractor_plate + (data.trailer_plate ? ' / '+data.trailer_plate : '') + (data.cubic_capacity ? ' ('+data.cubic_capacity+' م³)' : '');
        const op = new Option(label, data.id); truckSel.appendChild(op); truckSel.value = data.id;
      }
      toast('✅ تمت إضافة السيارة: ' + tractor);
    }
  );
}

function quickAddSite() {
  const clientId=document.getElementById('r-client').value;
  if(!clientId){toast('اختر العميل أولاً قبل إضافة الموقع',true);return;}
  const name=prompt('اسم الموقع الجديد:'); if(!name||!name.trim()) return;
  ins('sites',{name:name.trim(),client_id:parseInt(clientId)}).then(async()=>{
    await loadSitesForClient('r-client','r-site');
    const opt=Array.from(document.getElementById('r-site').options).find(o=>o.text===name.trim());
    if(opt){document.getElementById('r-site').value=opt.value; loadPriceForSite();}
    toast('✅ تمت إضافة الموقع: '+name);
  });
}

async function deleteReceipt(id) {
  if (!confirm('هل تريد حذف هذا الايصال نهائياً؟')) return;
  await sb.from('quarry_ledger').delete().eq('receipt_id', id);
  await sb.from('loading_receipts').delete().eq('id', id);
  renderReceipts(); refreshDashboard(); toast('تم الحذف نهائياً');
}

async function exportReceiptsCSV() {
  const {data:rows}=await sb.from('loading_receipts').select('receipt_number,loading_date,entry_date,supply_type,gross_cubic,deduction,transport_price,material_price,clients(name),sites(name),materials(name)').eq('is_active',true).order('id',{ascending:false});
  if (!rows?.length){toast('لا توجد بيانات',true);return;}
  const headers=['رقم الايصال','تاريخ التحميل','تاريخ الإدخال','العميل','الموقع','الخامة','نوع التوريد','قبل الخصم','الخصم','الصافي','سعر النقل','سعر الخامة','الإجمالي'];
  const csv='\uFEFF'+headers.join(',')+'\n'+rows.map(r=>{const net=r.gross_cubic-r.deduction,total=net*(r.transport_price+r.material_price);return[r.receipt_number,r.loading_date,r.entry_date,r.clients?.name,r.sites?.name,r.materials?.name,supplyLabel(r.supply_type),r.gross_cubic,r.deduction,net,r.transport_price,r.material_price,total.toFixed(2)].join(',');}).join('\n');
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));
  a.download='receipts_'+today()+'.csv'; a.click();
}

async function renderClients() {
  const search=document.getElementById('clients-search').value.toLowerCase();
  let rows=await q('clients',{eq:{is_active:true},order:'name'});
  if (search) rows=rows.filter(r=>r.name.toLowerCase().includes(search)||(r.phone||'').includes(search));
  const {data:sites}=await sb.from('sites').select('client_id').eq('is_active',true);
  const sc={};(sites||[]).forEach(s=>{sc[s.client_id]=(sc[s.client_id]||0)+1;});
  document.getElementById('clients-count').textContent=rows.length+' عميل';
  document.getElementById('clients-tbody').innerHTML=rows.map((r,i)=>`<tr>
    <td class="td-muted">${i+1}</td><td><strong>${r.name}</strong></td>
    <td class="td-muted">${r.phone||'—'}</td><td class="td-muted">${r.tax_number||'—'}</td>
    <td>${sc[r.id]||0} موقع</td><td>—</td>
    <td><button class="btn btn-ghost btn-sm" onclick="editClient(${r.id})">✏️</button>
    <button class="btn btn-ghost btn-sm" style="color:var(--danger)" onclick="deleteClient(${r.id})">🗑</button></td>
  </tr>`).join('')||'<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--muted)">لا يوجد عملاء</td></tr>';
}

async function saveClient(e) {
  e.preventDefault();
  const id=document.getElementById('client-id').value;
  const data={
    name:document.getElementById('client-name').value,
    phone:document.getElementById('client-phone').value,
    phone2:document.getElementById('client-phone2').value,
    email:document.getElementById('client-email').value,
    tax_number:document.getElementById('client-tax').value,
    address:document.getElementById('client-address').value,
    notes:document.getElementById('client-notes').value,
    opening_balance:parseFloat(document.getElementById('client-opening-balance').value)||0,
    opening_date:document.getElementById('client-opening-date').value||null,
  };
  if (id) {await upd('clients',data,{id:parseInt(id)});toast('✅ تم تحديث العميل');}
  else {await ins('clients',data);toast('✅ تم إضافة العميل');}
  await loadAllDropdowns(); closeModal('client-modal'); renderClients();
}

async function editClient(id) {
  const r=await qOne('clients',{eq:{id}}); if (!r) return;
  document.getElementById('client-id').value=r.id;
  document.getElementById('client-name').value=r.name;
  document.getElementById('client-phone').value=r.phone||'';
  document.getElementById('client-phone2').value=r.phone2||'';
  document.getElementById('client-email').value=r.email||'';
  document.getElementById('client-tax').value=r.tax_number||'';
  document.getElementById('client-address').value=r.address||'';
  document.getElementById('client-notes').value=r.notes||'';
  document.getElementById('client-opening-balance').value=r.opening_balance||'';
  document.getElementById('client-opening-date').value=r.opening_date||'';
  openModal('client-modal');
}

async function deleteClient(id) {
  if (!confirm('حذف العميل؟')) return;
  await upd('clients',{is_active:false},{id}); renderClients(); toast('تم الحذف');
}

async function openMergeClientsModal() {
  const {data:clients} = await sb.from('clients').select('id,name').eq('is_active',true).order('name');
  const opts = (clients||[]).map(c=>`<option value="${c.id}">${c.name}</option>`).join('');
  document.getElementById('merge-keep-client').innerHTML = opts;
  document.getElementById('merge-remove-client').innerHTML = opts;
  if ((clients||[]).length > 1) document.getElementById('merge-remove-client').selectedIndex = 1;
  document.getElementById('merge-client-preview').style.display = 'none';
  ['merge-keep-client','merge-remove-client'].forEach(elId => {
    document.getElementById(elId).onchange = previewMergeClients;
  });
  openModal('merge-clients-modal');
  await previewMergeClients();
}

async function previewMergeClients() {
  const keepId   = parseInt(document.getElementById('merge-keep-client').value);
  const removeId = parseInt(document.getElementById('merge-remove-client').value);
  const preview  = document.getElementById('merge-client-preview');
  if (keepId === removeId) {
    preview.innerHTML = '<span style="color:var(--danger)">⚠️ لا يمكن دمج العميل مع نفسه</span>';
    preview.style.display = 'block'; return;
  }
  const [{data:receipts},{data:invoices},{data:sites},{data:cashR},{data:removedClient}] = await Promise.all([
    sb.from('loading_receipts').select('id').eq('client_id', removeId).eq('is_active', true),
    sb.from('invoices').select('id').eq('client_id', removeId).eq('is_active', true),
    sb.from('sites').select('id').eq('client_id', removeId).eq('is_active', true),
    sb.from('client_cash_receipts').select('id').eq('client_id', removeId).eq('is_active', true),
    sb.from('clients').select('name,opening_balance').eq('id', removeId).single(),
  ]);
  preview.innerHTML = `
    <strong>سيتم نقل هذه السجلات من العميل المكرر إلى الأصلي:</strong><br><br>
    📦 ${(receipts||[]).length} إيصال تحميل &nbsp;|&nbsp;
    📋 ${(invoices||[]).length} مستخلص/فاتورة &nbsp;|&nbsp;
    📍 ${(sites||[]).length} موقع &nbsp;|&nbsp;
    💵 ${(cashR||[]).length} استلام نقدي
    ${removedClient?.opening_balance ? `<br><br>⚠️ <strong>تنبيه:</strong> العميل المكرر عنده رصيد افتتاحي <strong>${fmt(removedClient.opening_balance)}</strong> — لن يُنقل تلقائياً، راجعه يدوياً.` : ''}
    <br><br>ثم سيُحذف العميل المكرر نهائياً.`;
  preview.style.display = 'block';
}

async function confirmMergeClients() {
  const keepId   = parseInt(document.getElementById('merge-keep-client').value);
  const removeId = parseInt(document.getElementById('merge-remove-client').value);
  if (keepId === removeId) { toast('اختر عميليْن مختلفيْن', true); return; }
  if (!confirm('هل أنت متأكد من دمج العميليْن؟ لا يمكن التراجع.')) return;

  // نقل كل السجلات المرتبطة
  await Promise.all([
    sb.from('loading_receipts').update({client_id: keepId}).eq('client_id', removeId),
    sb.from('invoices').update({client_id: keepId}).eq('client_id', removeId),
    sb.from('sites').update({client_id: keepId}).eq('client_id', removeId),
    sb.from('client_cash_receipts').update({client_id: keepId}).eq('client_id', removeId),
  ]);
  // حذف العميل المكرر
  await sb.from('clients').update({is_active: false}).eq('id', removeId);

  closeModal('merge-clients-modal');
  renderClients();
  await loadAllDropdowns();
  toast('✅ تم دمج العميليْن بنجاح — راجع كشف الحساب الآن');
}

async function populateSiteClientFilter() {
  const sel=document.getElementById('sites-client-filter');
  sel.innerHTML='<option value="">كل العملاء</option>';
  _cache.clients.forEach(c=>{const o=document.createElement('option');o.value=c.id;o.textContent=c.name;sel.appendChild(o);});
  populateSelect('site-client',_cache.clients,'id',r=>r.name);
}

async function renderSites() {
  const search=document.getElementById('sites-search').value.toLowerCase();
  const clientF=document.getElementById('sites-client-filter').value;
  let req=sb.from('sites').select('id,name,location,contact_name,client_id,clients(name)').eq('is_active',true);
  if (clientF) req=req.eq('client_id',parseInt(clientF));
  let {data:rows}=await req.order('name'); rows=rows||[];
  if (search) rows=rows.filter(r=>r.name.toLowerCase().includes(search)||r.clients?.name?.toLowerCase().includes(search));
  document.getElementById('sites-tbody').innerHTML=rows.map((r,i)=>`<tr>
    <td class="td-muted">${i+1}</td><td><strong>${r.name}</strong></td>
    <td>${r.clients?.name||''}</td><td class="td-muted">${r.location||'—'}</td>
    <td class="td-muted">${r.contact_name||'—'}</td>
    <td><button class="btn btn-ghost btn-sm" onclick="editSite(${r.id})">✏️</button>
    <button class="btn btn-ghost btn-sm btn-teal" onclick="manageSitePrices(${r.id},'${(r.name||'').replace(/'/g,'')}')">💰 أسعار</button>
    <button class="btn btn-ghost btn-sm" style="color:var(--danger)" onclick="deleteSite(${r.id})">🗑</button></td>
  </tr>`).join('')||'<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--muted)">لا توجد مواقع</td></tr>';
}

async function saveSite(e) {
  e.preventDefault();
  const id=document.getElementById('site-id').value;
  const data={client_id:parseInt(document.getElementById('site-client').value),name:document.getElementById('site-name').value,location:document.getElementById('site-location').value,contact_name:document.getElementById('site-contact-name').value,contact_phone:document.getElementById('site-contact-phone').value,notes:document.getElementById('site-notes').value};
  if (id) await upd('sites',data,{id:parseInt(id)});
  else await ins('sites',data);
  closeModal('site-modal'); renderSites(); await loadAllDropdowns(); toast('✅ تم حفظ الموقع');
}

async function editSite(id) {
  const r=await qOne('sites',{eq:{id}}); if (!r) return;
  await populateSiteClientFilter();
  document.getElementById('site-id').value=r.id;
  setTimeout(()=>{
    document.getElementById('site-client').value=r.client_id;
    document.getElementById('site-name').value=r.name;
    document.getElementById('site-location').value=r.location||'';
    document.getElementById('site-contact-name').value=r.contact_name||'';
    document.getElementById('site-contact-phone').value=r.contact_phone||'';
    document.getElementById('site-notes').value=r.notes||'';
  },50);
  openModal('site-modal');
}

async function deleteSite(id) {
  if (!confirm('حذف الموقع؟')) return;
  await upd('sites',{is_active:false},{id}); renderSites(); toast('تم الحذف');
}

// ================================================================
// نظام إدارة أسعار المواقع - يدعم سعر الشراء وسعر البيع
// ================================================================

window._spValues   = {};
window._spSiteId   = null;
window._spSiteName = null;
window._spMaterials = null;
window._spExisting = null;

// field: 't' نقل | 'm' خامة | 'ts' سعر بيع نقل | 'ms' سعر بيع خامة
function _spSet(matId, tp, field, val) {
  window._spValues[matId + '_' + tp + '_' + field] = val;
  // تحديث الهامش تلقائياً
  _spUpdateMargin(matId, tp, field);
}

function _spGet(matId, tp, field) {
  const k = matId + '_' + tp + '_' + field;
  return window._spValues.hasOwnProperty(k) ? window._spValues[k] : null;
}

function _spPrice(v) {
  if (v === null || v === undefined || v === '') return 0;
  const n = parseFloat(String(v).replace(',', '.'));
  return isNaN(n) ? 0 : Math.round(n * 100) / 100;
}

function _spUpdateMargin(matId, tp, changedField) {
  // حساب الهامش وعرضه في المودال
  const pairs = {
    't':  { buy: 't',  sell: 'ts', div: `margin_${matId}_${tp}_t`  },
    'ts': { buy: 't',  sell: 'ts', div: `margin_${matId}_${tp}_t`  },
    'm':  { buy: 'm',  sell: 'ms', div: `margin_${matId}_${tp}_m`  },
    'ms': { buy: 'm',  sell: 'ms', div: `margin_${matId}_${tp}_m`  },
  };
  const pair = pairs[changedField]; if (!pair) return;
  const buy  = _spPrice(_spGet(matId, tp, pair.buy));
  const sell = _spPrice(_spGet(matId, tp, pair.sell));
  const el   = document.getElementById(pair.div); if (!el) return;
  if (sell === 0 && buy === 0) { el.textContent = '—'; el.style.color = 'var(--muted)'; return; }
  const margin = sell - buy;
  const pct    = buy > 0 ? ((margin / buy) * 100).toFixed(1) : '∞';
  el.textContent = (margin >= 0 ? '+' : '') + margin.toFixed(2) + ' (' + pct + '%)';
  el.style.color = margin >= 0 ? 'var(--success)' : 'var(--danger)';
}

async function manageSitePrices(siteId, siteName) {
  document.getElementById('prices-modal-dyn')?.remove();

  const materials = _cache.materials;
  if (!materials || materials.length === 0) {
    toast('⚠️ لا توجد خامات مضافة في النظام', true); return;
  }

  const { data: existing, error: exErr } = await sb
    .from('site_material_prices').select('*')
    .eq('site_id', siteId)
    .order('effective_date', { ascending: false });

  if (exErr) { toast('❌ خطأ في قراءة الأسعار: ' + exErr.message, true); return; }

  window._spValues    = {};
  window._spSiteId    = siteId;
  window._spSiteName  = siteName;
  window._spMaterials = materials;
  window._spExisting  = existing || [];
  // إعادة فحص أعمدة البيع في كل مرة نفتح مودال جديد
  window._spHasSellCols = undefined;

  const TYPES = [
    { val: 'transport_only',  label: 'نولون فقط',  color: '#0891B2', field: 't',    buyLabel: 'شراء نقل / م³',     sellLabel: 'بيع نقل / م³'     },
    { val: 'full_supply',     label: 'شامل',        color: '#16A34A', field: 't',    buyLabel: 'شراء شامل / م³',    sellLabel: 'بيع شامل / م³'    },
    { val: 'material_only',   label: 'حجر فقط',    color: '#D97706', field: 'm',    buyLabel: 'شراء حجر / م³',     sellLabel: 'بيع حجر / م³'     },
    { val: 'stone_transport', label: 'حجر + مشال', color: '#DC2626', field: 'both', buyLabelT: 'شراء مشال / م³', sellLabelT: 'بيع مشال / م³',
                                                                                      buyLabelM: 'شراء حجر / م³',  sellLabelM: 'بيع حجر / م³'   },
  ];

  function getLatestPrice(matId, supplyType, field) {
    const recs = (existing || []).filter(
      e => String(e.material_id) === String(matId) && e.supply_type === supplyType
    );
    if (!recs.length) return 0;
    recs.sort((a, b) => {
      const d = (b.effective_date || '').localeCompare(a.effective_date || '');
      return d !== 0 ? d : (b.id || 0) - (a.id || 0);
    });
    const rec = recs[0];
    if (field === 't')  return _spPrice(rec.transport_price);
    if (field === 'm')  return _spPrice(rec.material_price);
    if (field === 'ts') return _spPrice(rec.selling_transport_price);
    if (field === 'ms') return _spPrice(rec.selling_material_price);
    return 0;
  }

  // دالة بناء حقلي شراء+بيع مع مؤشر الهامش
  function buildPriceFields(matId, tpVal, buyFld, sellFld, bLabel, sLabel) {
    const bv = getLatestPrice(matId, tpVal, buyFld);
    const sv = getLatestPrice(matId, tpVal, sellFld);
    _spSet(matId, tpVal, buyFld,  bv);
    _spSet(matId, tpVal, sellFld, sv);
    const margin     = _spPrice(sv) - _spPrice(bv);
    const pct        = bv > 0 ? ((margin / bv) * 100).toFixed(1) : '∞';
    const mColor     = margin >= 0 ? 'var(--success)' : 'var(--danger)';
    const mText      = (sv === 0 && bv === 0) ? '—' : ((margin >= 0 ? '+' : '') + margin.toFixed(2) + ' (' + pct + '%)');
    const marginId   = `margin_${matId}_${tpVal}_${buyFld}`;
    return `
      <div style="margin-bottom:6px">
        <div style="font-size:10px;color:var(--muted);margin-bottom:2px">🏭 ${bLabel}</div>
        <input type="number" min="0" step="0.01" value="${bv}"
          data-matid="${matId}" data-tp="${tpVal}" data-field="${buyFld}"
          oninput="_spSet(this.dataset.matid,this.dataset.tp,this.dataset.field,this.value)"
          style="width:100%;border:1.5px solid #CBD5E1;border-radius:6px;padding:5px 8px;font-size:13px;box-sizing:border-box;font-family:inherit;background:#f8fafc">
      </div>
      <div style="margin-bottom:4px">
        <div style="font-size:10px;color:var(--muted);margin-bottom:2px">👤 ${sLabel}</div>
        <input type="number" min="0" step="0.01" value="${sv}"
          data-matid="${matId}" data-tp="${tpVal}" data-field="${sellFld}"
          oninput="_spSet(this.dataset.matid,this.dataset.tp,this.dataset.field,this.value)"
          style="width:100%;border:1.5px solid #93C5FD;border-radius:6px;padding:5px 8px;font-size:13px;font-weight:600;box-sizing:border-box;font-family:inherit;background:#EFF6FF">
      </div>
      <div style="font-size:10px;font-weight:600;text-align:center;padding:3px 6px;background:var(--sand);border-radius:5px" id="${marginId}">
        <span style="color:var(--muted);font-size:9px">هامش: </span><span style="color:${mColor}">${mText}</span>
      </div>`;
  }

  let html = '';

  // أيقونة توضيحية
  html += `<div style="display:flex;gap:16px;align-items:center;margin-bottom:14px;background:var(--white);border-radius:8px;padding:10px 14px;border:1px solid var(--sand-dd);font-size:12px">
    <span>🏭 <strong style="color:var(--stone-d)">سعر الشراء</strong> = سعر المورد</span>
    <span>👤 <strong style="color:var(--rust)">سعر البيع</strong> = سعر العميل</span>
    <span style="color:var(--success)">📈 الهامش = البيع - الشراء</span>
  </div>`;

  materials.forEach(mat => {
    html += `<div style="background:var(--sand);border-radius:8px;padding:14px;margin-bottom:12px">
      <div style="font-weight:700;margin-bottom:10px;font-size:14px">🪨 ${mat.name}</div>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px">`;

    TYPES.forEach(tp => {
      html += `<div style="background:var(--white);padding:10px;border-radius:8px;border:2px solid ${tp.color}44">
        <div style="font-weight:700;margin-bottom:8px;color:${tp.color};font-size:12px;border-bottom:1px solid ${tp.color}22;padding-bottom:6px">${tp.label}</div>`;

      if (tp.field === 'both') {
        html += buildPriceFields(mat.id, tp.val, 't', 'ts', tp.buyLabelT, tp.sellLabelT);
        html += `<div style="border-top:1px dashed var(--sand-dd);margin:6px 0"></div>`;
        html += buildPriceFields(mat.id, tp.val, 'm', 'ms', tp.buyLabelM, tp.sellLabelM);
      } else {
        const sf = tp.field === 't' ? 'ts' : 'ms';
        html += buildPriceFields(mat.id, tp.val, tp.field, sf, tp.buyLabel, tp.sellLabel);
      }

      html += `</div>`;
    });

    html += `</div></div>`;
  });

  // تاريخ السريان
  html += `<div style="background:var(--sand);border-radius:8px;padding:12px;margin-bottom:12px;border:1px solid var(--sand-dd)">
    <div style="font-size:13px;font-weight:600;color:var(--stone-d);margin-bottom:8px">📅 تاريخ سريان الأسعار الجديدة</div>
    <input type="date" id="prices-effective-date" value="${today()}"
      style="border:1.5px solid var(--sand-dd);border-radius:8px;padding:8px 12px;font-family:inherit;font-size:13px;background:var(--white);width:200px">
    <div style="font-size:11.5px;color:var(--muted);margin-top:6px">⚠️ الإيصالات المسجلة قبل هذا التاريخ ستبقى بأسعارها القديمة</div>
  </div>`;

  html += `<div style="display:flex;gap:10px;margin-top:4px">
    <button class="btn btn-primary" style="flex:1" onclick="saveSitePrices()">💾 حفظ الأسعار</button>
    <button class="btn btn-secondary" style="flex:1" onclick="showPriceHistory(${siteId},'${siteName.replace(/'/g,"\'")}')">📋 تاريخ الأسعار</button>
  </div>`;

  const modal = document.createElement('div');
  modal.className = 'modal-overlay open';
  modal.id = 'prices-modal-dyn';
  modal.innerHTML = `<div class="modal modal-lg">
    <div class="modal-header">
      <span class="modal-title">💰 إدارة أسعار الموقع — ${siteName}</span>
      <button class="modal-close" onclick="document.getElementById('prices-modal-dyn').remove()">✕</button>
    </div>
    <div class="modal-body" style="max-height:75vh;overflow-y:auto">${html}</div>
  </div>`;
  modal.onclick = e => { if (e.target === modal) modal.remove(); };
  document.body.appendChild(modal);
}

async function saveSitePrices() {
  const siteId    = window._spSiteId;
  const materials = window._spMaterials;
  const existing  = window._spExisting;

  if (!siteId || !materials) {
    toast('❌ خطأ داخلي: بيانات المودال غير موجودة', true); return;
  }

  const effectiveDate = document.getElementById('prices-effective-date')?.value || today();

  // اكتشف هل أعمدة البيع موجودة في قاعدة البيانات (مرة واحدة فقط)
  const hasSellCols = window._spHasSellCols ?? await (async () => {
    const { error } = await sb.from('site_material_prices')
      .select('selling_transport_price,selling_material_price').limit(1);
    const ok = !error;
    window._spHasSellCols = ok;
    return ok;
  })();

  const TYPES = [
    { val: 'transport_only',  ft: 't',  fm: null, fts: 'ts', fms: null  },
    { val: 'full_supply',     ft: 't',  fm: null, fts: 'ts', fms: null  },
    { val: 'material_only',   ft: null, fm: 'm',  fts: null, fms: 'ms'  },
    { val: 'stone_transport', ft: 't',  fm: 'm',  fts: 'ts', fms: 'ms'  },
  ];

  let changed = 0, errors = 0, warnedSell = false;

  for (const mat of materials) {
    for (const tp of TYPES) {
      const tp_price  = tp.ft  ? _spPrice(_spGet(mat.id, tp.val, 't'))  : 0;
      const mp_price  = tp.fm  ? _spPrice(_spGet(mat.id, tp.val, 'm'))  : 0;
      const stp_price = tp.fts ? _spPrice(_spGet(mat.id, tp.val, 'ts')) : 0;
      const smp_price = tp.fms ? _spPrice(_spGet(mat.id, tp.val, 'ms')) : 0;

      // جلب آخر سعر محفوظ لهذا النوع فقط
      const recs = (existing || []).filter(
        e => String(e.material_id) === String(mat.id) && e.supply_type === tp.val
      );
      recs.sort((a, b) => {
        const d = (b.effective_date || '').localeCompare(a.effective_date || '');
        return d !== 0 ? d : (b.id || 0) - (a.id || 0);
      });
      const curRec = recs[0] || null;
      const curT   = _spPrice(curRec?.transport_price);
      const curM   = _spPrice(curRec?.material_price);
      const curST  = _spPrice(curRec?.selling_transport_price);
      const curSM  = _spPrice(curRec?.selling_material_price);

      // تجاهل لو ما في أي قيمة أصلاً ولا يوجد سجل قديم
      if (!curRec && tp_price === 0 && mp_price === 0 && stp_price === 0 && smp_price === 0) continue;

      // تجاهل لو القيم لم تتغير عن آخر سجل
      const sellMatch = hasSellCols ? (curST === stp_price && curSM === smp_price) : true;
      if (curRec && curT === tp_price && curM === mp_price && sellMatch) continue;

      // بناء السجل حسب ما تدعمه قاعدة البيانات
      const record = {
        site_id:         Number(siteId),
        material_id:     Number(mat.id),
        supply_type:     tp.val,
        transport_price: tp_price,
        material_price:  mp_price,
        effective_date:  effectiveDate,
      };
      if (hasSellCols) {
        record.selling_transport_price = stp_price;
        record.selling_material_price  = smp_price;
      } else if ((stp_price > 0 || smp_price > 0) && !warnedSell) {
        warnedSell = true;
        toast('⚠️ أسعار البيع لم تُحفظ — يلزم تشغيل SQL الترقية في Supabase (راجع 🔧 تشخيص DB)', true);
      }

      const { error } = await sb.from('site_material_prices').insert(record);
      if (error) { console.error('خطأ حفظ سعر:', tp.val, mat.name, error); errors++; }
      else changed++;
    }
  }

  document.getElementById('prices-modal-dyn')?.remove();

  if (errors > 0)       toast(`⚠️ تم حفظ ${changed} سعر، فشل ${errors} — راجع الـ console`, true);
  else if (changed > 0) toast(`✅ تم حفظ ${changed} سعر بنجاح`);
  else                  toast('لم يتم تغيير أي أسعار');
}

async function showPriceHistory(siteId, siteName) {
  const typeLabels = {
    transport_only:  'نولون فقط',
    full_supply:     'شامل',
    material_only:   'حجر فقط',
    stone_transport: 'حجر + مشال'
  };

  // جلب الأسعار — جرب مع أعمدة البيع أولاً، لو فشل اجلب بدونها
  let rows = [], hasSell = false;
  const res1 = await sb.from('site_material_prices')
    .select('id,effective_date,supply_type,transport_price,material_price,selling_transport_price,selling_material_price,materials(name)')
    .eq('site_id', siteId).order('effective_date', { ascending: false });

  if (!res1.error) {
    rows = res1.data || []; hasSell = true; window._spHasSellCols = true;
  } else {
    const res2 = await sb.from('site_material_prices')
      .select('id,effective_date,supply_type,transport_price,material_price,materials(name)')
      .eq('site_id', siteId).order('effective_date', { ascending: false });
    rows = res2.data || []; window._spHasSellCols = false;
  }

  // فلتر: اعرض فقط الصفوف اللي فيها سعر فعلي غير صفر
  const activeRows = rows.filter(r =>
    (r.transport_price || 0) > 0 || (r.material_price || 0) > 0 ||
    (r.selling_transport_price || 0) > 0 || (r.selling_material_price || 0) > 0
  );

  const tableRows = activeRows.map(r => {
    const buyT  = r.transport_price         || 0;
    const buyM  = r.material_price          || 0;
    const sellT = r.selling_transport_price || 0;
    const sellM = r.selling_material_price  || 0;
    const margin    = (sellT + sellM) - (buyT + buyM);
    const mColor    = margin > 0 ? 'var(--success)' : margin < 0 ? 'var(--danger)' : 'var(--muted)';
    const marginTxt = (sellT + sellM) === 0 ? '—' : (margin >= 0 ? '+' : '') + fmt(margin);
    const sellCols  = hasSell ? `
      <td style="color:var(--rust);font-weight:600">${sellT > 0 ? fmt(sellT) : '—'}</td>
      <td style="color:var(--rust);font-weight:600">${sellM > 0 ? fmt(sellM) : '—'}</td>
      <td style="color:${mColor};font-weight:700">${marginTxt}</td>` : '';
    return `<tr>
      <td class="td-muted">${r.effective_date || '—'}</td>
      <td><strong>${r.materials?.name || ''}</strong></td>
      <td><span class="badge badge-muted">${typeLabels[r.supply_type] || r.supply_type}</span></td>
      <td style="color:var(--stone-d)">${buyT > 0 ? fmt(buyT) : '—'}</td>
      <td style="color:var(--stone-d)">${buyM > 0 ? fmt(buyM) : '—'}</td>
      ${sellCols}
      <td><button onclick="deletePriceRecord(${r.id},'${siteId}','${siteName.replace(/'/g,"\'")}')"
        style="background:none;border:none;cursor:pointer;color:#dc2626;font-size:16px;padding:2px 6px;border-radius:4px"
        title="حذف هذا السجل">🗑</button></td>
    </tr>`;
  }).join('') || `<tr><td colspan="${hasSell ? 9 : 6}" style="text-align:center;padding:20px;color:var(--muted)">لا يوجد تاريخ أسعار</td></tr>`;

  const sellHeaders = hasSell ? `<th style="color:var(--rust)">👤 بيع نقل</th><th style="color:var(--rust)">👤 بيع حجر</th><th>الهامش</th>` : '';
  const sellNote    = hasSell ? '' : `<div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:8px;padding:8px 12px;margin-bottom:10px;font-size:12px;color:#92400e">⚡ أعمدة أسعار البيع غير موجودة بعد — شغّل <strong>ALTER TABLE</strong> من 🔧 تشخيص DB</div>`;

  document.getElementById('price-history-modal')?.remove();
  const modal = document.createElement('div');
  modal.className = 'modal-overlay open';
  modal.id = 'price-history-modal';
  modal.innerHTML = `<div class="modal modal-lg">
    <div class="modal-header">
      <span class="modal-title">📋 تاريخ الأسعار — ${siteName}</span>
      <button class="modal-close" onclick="document.getElementById('price-history-modal').remove()">✕</button>
    </div>
    <div class="modal-body" style="max-height:70vh;overflow-y:auto">
      ${sellNote}
      <div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap;margin-bottom:12px;background:var(--sand);border-radius:8px;padding:8px 12px;font-size:12px;border:1px solid var(--sand-dd)">
        <span>🏭 <strong style="color:var(--stone-d)">شراء</strong> = سعر المورد</span>
        ${hasSell ? `<span>👤 <strong style="color:var(--rust)">بيع</strong> = سعر العميل</span>` : ''}
        <span style="color:var(--muted);font-size:11px">📌 الصفوف ذات القيم الصفرية مخفية</span>
      </div>
      <div class="table-wrap"><table>
        <thead><tr>
          <th>تاريخ السريان</th><th>الخامة</th><th>نوع التوريد</th>
          <th style="color:var(--stone-d)">🏭 شراء نقل</th><th style="color:var(--stone-d)">🏭 شراء حجر</th>
          ${sellHeaders}<th>حذف</th>
        </tr></thead>
        <tbody>${tableRows}</tbody>
      </table></div>
    </div>
  </div>`;
  modal.onclick = e => { if (e.target === modal) modal.remove(); };
  document.body.appendChild(modal);
}

async function deletePriceRecord(recordId, siteId, siteName) {
  if (!confirm('حذف هذا السجل نهائياً؟')) return;
  const { error } = await sb.from('site_material_prices').delete().eq('id', recordId);
  if (error) {
    toast('❌ خطأ في الحذف: ' + error.message, true);
    return;
  }
  toast('✅ تم حذف السجل');
  // أعد فتح سجل التاريخ
  document.getElementById('price-history-modal')?.remove();
  await showPriceHistory(siteId, siteName);
}

async function openDbDiagnostic() {
  document.getElementById('db-diag-modal')?.remove();

  const SUPABASE_URL  = window.__ENV?.SUPABASE_URL || '';
  const SUPABASE_KEY  = window._sbKey  || document.querySelector('script[data-sbkey]')?.dataset?.sbkey || '';

  // ── فحص الجدول ──
  const { data: smpData, error: smpErr } = await sb
    .from('site_material_prices').select('*').limit(5);

  // ── فحص الأعمدة المطلوبة بشكل مباشر ──
  const requiredCols = ['id','site_id','material_id','supply_type',
                        'transport_price','material_price','effective_date'];
  let colCheck = null, colErr = null;
  if (!smpErr) {
    const res = await sb.from('site_material_prices')
      .select('id,site_id,material_id,supply_type,transport_price,material_price,effective_date')
      .limit(1);
    colErr  = res.error;
    colCheck = res.data;
  }

  // ── عدد السجلات ──
  const { count } = await sb.from('site_material_prices')
    .select('*', { count: 'exact', head: true });

  // ── قيم supply_type الموجودة ──
  const { data: typeRows } = await sb.from('site_material_prices')
    .select('supply_type').limit(200);
  const typeCounts = {};
  (typeRows || []).forEach(r => { typeCounts[r.supply_type] = (typeCounts[r.supply_type]||0)+1; });

  // ── بناء HTML التشخيص ──
  const ok  = s => `<span style="color:#16a34a;font-weight:700">✅ ${s}</span>`;
  const err = s => `<span style="color:#dc2626;font-weight:700">❌ ${s}</span>`;
  const wrn = s => `<span style="color:#d97706;font-weight:700">⚠️ ${s}</span>`;

  let html = `<div style="font-family:monospace;font-size:13px">`;

  // ── حالة الجدول ──
  html += `<div style="background:#f8fafc;border-radius:8px;padding:14px;margin-bottom:12px;border:1px solid #e2e8f0">
    <div style="font-weight:700;margin-bottom:10px;font-size:14px">📋 جدول site_material_prices</div>`;

  if (smpErr) {
    html += `<div>${err('الجدول غير موجود!')}</div>
    <div style="color:#dc2626;margin-top:6px;font-size:12px">${smpErr.message}</div>
    <div style="margin-top:10px;padding:10px;background:#fef2f2;border-radius:6px;font-size:12px;color:#991b1b">
      <strong>الحل:</strong> شغّل الـ SQL التالي في Supabase Dashboard → SQL Editor:
    </div>`;
    html += `<pre style="background:#1e293b;color:#e2e8f0;padding:12px;border-radius:6px;margin-top:8px;font-size:11px;overflow-x:auto">CREATE TABLE IF NOT EXISTS site_material_prices (
  id                       bigserial PRIMARY KEY,
  site_id                  bigint NOT NULL REFERENCES sites(id),
  material_id              bigint NOT NULL REFERENCES materials(id),
  supply_type              text   NOT NULL,
  transport_price          numeric(12,2) DEFAULT 0,
  material_price           numeric(12,2) DEFAULT 0,
  selling_transport_price  numeric(12,2) DEFAULT 0,
  selling_material_price   numeric(12,2) DEFAULT 0,
  effective_date           date NOT NULL,
  created_at               timestamptz DEFAULT now()
);
ALTER TABLE site_material_prices ENABLE ROW LEVEL SECURITY;
CREATE POLICY "allow_all" ON site_material_prices
  FOR ALL USING (true) WITH CHECK (true);</pre>`;
  } else {
    html += `<div>${ok('الجدول موجود')} — إجمالي السجلات: <strong>${count ?? '?'}</strong></div>`;

    if (colErr) {
      html += `<div style="margin-top:8px">${err('أعمدة ناقصة: ' + colErr.message)}</div>`;
      html += `<div style="margin-top:8px;padding:10px;background:#fef2f2;border-radius:6px;font-size:12px;color:#991b1b">
        <strong>الحل:</strong> الجدول موجود لكن بنيته قديمة. شغّل هذا في SQL Editor:
      </div>`;
      html += `<pre style="background:#1e293b;color:#e2e8f0;padding:12px;border-radius:6px;margin-top:8px;font-size:11px;overflow-x:auto">ALTER TABLE site_material_prices
  ADD COLUMN IF NOT EXISTS transport_price         numeric(12,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS material_price          numeric(12,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS supply_type             text,
  ADD COLUMN IF NOT EXISTS effective_date          date,
  ADD COLUMN IF NOT EXISTS selling_transport_price numeric(12,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS selling_material_price  numeric(12,2) DEFAULT 0;</pre>`;
    } else {
      html += `<div style="margin-top:6px">${ok('جميع الأعمدة الأساسية موجودة')}</div>`;
      // تحقق من وجود أعمدة أسعار البيع الجديدة
      html += `<div style="margin-top:10px;padding:10px;background:#fffbeb;border-radius:6px;border:1px solid #fcd34d;font-size:12px">
        <strong>⚡ ترقية اختيارية — أعمدة أسعار البيع للعميل</strong><br>
        <span style="color:#92400e">إذا كانت أسعار البيع لا تُحفظ، شغّل هذا في Supabase SQL Editor:</span>
        <pre style="background:#1e293b;color:#e2e8f0;padding:10px;border-radius:6px;margin-top:6px;font-size:11px;overflow-x:auto">ALTER TABLE site_material_prices
  ADD COLUMN IF NOT EXISTS selling_transport_price numeric(12,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS selling_material_price  numeric(12,2) DEFAULT 0;</pre>
      </div>`;
    }

    // ── قيم supply_type ──
    html += `<div style="margin-top:12px;font-weight:700;margin-bottom:6px">أنواع التوريد المحفوظة:</div>`;
    const validTypes = ['transport_only','full_supply','material_only','stone_transport'];
    const typeLabels = {
      transport_only: 'نولون فقط',
      full_supply:    'شامل',
      material_only:  'حجر فقط',
      stone_transport:'حجر + مشال'
    };
    if (Object.keys(typeCounts).length === 0) {
      html += `<div style="color:#64748b">— الجدول فارغ (لم يتم حفظ أي أسعار بعد)</div>`;
    } else {
      Object.entries(typeCounts).forEach(([t, n]) => {
        const isValid = validTypes.includes(t);
        html += `<div style="margin:3px 0">${isValid ? ok(typeLabels[t]||t) : err('نوع غير معروف: '+t)}
          — <strong>${n}</strong> سجل</div>`;
      });
    }

    // ── آخر 3 سجلات ──
    if (smpData && smpData.length > 0) {
      html += `<div style="margin-top:12px;font-weight:700;margin-bottom:6px">آخر السجلات:</div>`;
      html += `<pre style="background:#f1f5f9;padding:10px;border-radius:6px;font-size:11px;overflow-x:auto;max-height:150px">${JSON.stringify(smpData.slice(0,3), null, 2)}</pre>`;
    }
  }

  html += `</div>`;

  // ── زر اختبار الحفظ ──
  html += `<div style="background:#f0fdf4;border-radius:8px;padding:14px;margin-bottom:12px;border:1px solid #bbf7d0">
    <div style="font-weight:700;margin-bottom:8px">🧪 اختبار حفظ سعر تجريبي</div>
    <div style="font-size:12px;color:#166534;margin-bottom:10px">يحفظ سعر 999 للخامة الأولى/شامل ثم يحذفه فوراً</div>
    <button class="btn btn-primary" onclick="runSavePriceTest()" style="font-size:13px">▶ تشغيل الاختبار</button>
    <div id="test-result" style="margin-top:10px;font-size:13px"></div>
  </div>`;

  // ── ملاحظة نهائية ──
  if (!smpErr && !colErr) {
    html += `<div style="background:#eff6ff;border-radius:8px;padding:14px;border:1px solid #bfdbfe">
      <div style="font-weight:700;color:#1d4ed8;margin-bottom:6px">💡 قاعدة البيانات تبدو سليمة</div>
      <div style="font-size:12px;color:#1e40af">لو المشكلة لا تزال موجودة، اضغط اختبار الحفظ أعلاه للتأكد من إمكانية الكتابة.</div>
    </div>`;
  }

  // ── فحص invoice_items: هل receipt_id nullable? ──
  const { error: invItemsErr } = await sb.from('invoice_items')
    .insert({ invoice_id: 0, receipt_id: null, net_cubic: 0, unit_price: 0 })
    .select().single();
  // نحاول نحذف السجل التجريبي لو اتحفظ
  if (!invItemsErr) {
    await sb.from('invoice_items').delete().eq('invoice_id', 0).eq('net_cubic', 0);
  }
  const invItemsNullable = !invItemsErr || !invItemsErr.message?.toLowerCase().includes('null');
  const invItemsFkErr = invItemsErr?.message?.toLowerCase().includes('foreign key') || invItemsErr?.message?.toLowerCase().includes('violates');
  // لو الـ error بسبب FK على invoice_id=0 مش بسبب NOT NULL، يعني receipt_id nullable ✅
  const receiptIdNullable = !invItemsErr || invItemsFkErr;

  html += `<div style="background:#f8fafc;border-radius:8px;padding:14px;margin-bottom:12px;border:1px solid #e2e8f0;margin-top:12px">
    <div style="font-weight:700;margin-bottom:10px;font-size:14px">📋 جدول invoice_items — الكميات الإضافية</div>`;

  if (receiptIdNullable) {
    html += `<div>${ok('receipt_id يقبل NULL — الكميات الإضافية ستُحفظ بشكل صحيح ✅')}</div>`;
  } else {
    html += `<div>${err('receipt_id لا يقبل NULL — الكميات الإضافية لا تُحفظ!')}</div>`;
    html += `<div style="margin-top:10px;padding:10px;background:#fef2f2;border-radius:6px;font-size:12px;color:#991b1b">
      <strong>الحل المطلوب:</strong> شغّل هذا الـ SQL في Supabase Dashboard → SQL Editor:
    </div>`;
    html += `<pre style="background:#1e293b;color:#e2e8f0;padding:12px;border-radius:6px;margin-top:8px;font-size:12px;user-select:all">ALTER TABLE invoice_items ALTER COLUMN receipt_id DROP NOT NULL;</pre>`;
    html += `<div style="font-size:12px;color:#555;margin-top:6px">بعد تشغيل الـ SQL، أعد تحميل الصفحة وجرب حفظ كمية إضافية مرة تانية.</div>`;
  }

  // فحص material_id column
  const { error: matColErr } = await sb.from('invoice_items')
    .select('material_id').limit(1);
  if (!matColErr) {
    html += `<div style="margin-top:8px">${ok('material_id موجود — اسم الخامة في الكميات الإضافية يُحفظ ✅')}</div>`;
  } else {
    html += `<div style="margin-top:8px">${err('material_id غير موجود — اسم الخامة لن يُحفظ للكميات الإضافية')}</div>`;
    html += `<pre style="background:#1e293b;color:#e2e8f0;padding:12px;border-radius:6px;margin-top:8px;font-size:12px;user-select:all">ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS material_id bigint REFERENCES materials(id);</pre>`;
  }

  html += `</div>`;

  html += `</div>`;

  const modal = document.createElement('div');
  modal.className = 'modal-overlay open';
  modal.id = 'db-diag-modal';
  modal.innerHTML = `<div class="modal modal-lg">
    <div class="modal-header">
      <span class="modal-title">🔧 تشخيص قاعدة البيانات</span>
      <button class="modal-close" onclick="document.getElementById('db-diag-modal').remove()">✕</button>
    </div>
    <div class="modal-body" style="max-height:75vh;overflow-y:auto">${html}</div>
  </div>`;
  modal.onclick = e => { if (e.target === modal) modal.remove(); };
  document.body.appendChild(modal);
}

async function runSavePriceTest() {
  const resultEl = document.getElementById('test-result');
  if (!resultEl) return;
  resultEl.innerHTML = '⏳ جاري الاختبار...';

  const { data: sites } = await sb.from('sites').select('id').eq('is_active', true).limit(1);
  const { data: mats  } = await sb.from('materials').select('id').eq('is_active', true).limit(1);

  if (!sites?.length || !mats?.length) {
    resultEl.innerHTML = '<span style="color:#dc2626">❌ لا توجد مواقع أو خامات للاختبار</span>';
    return;
  }

  const testRec = {
    site_id:         sites[0].id,
    material_id:     mats[0].id,
    supply_type:     'full_supply',
    transport_price: 999,
    material_price:  0,
    effective_date:  new Date().toISOString().split('T')[0]
  };

  const { data: inserted, error: insErr } = await sb
    .from('site_material_prices').insert(testRec).select().single();

  if (insErr) {
    resultEl.innerHTML = `<span style="color:#dc2626">❌ فشل الحفظ: ${insErr.message}</span>`;
    return;
  }

  // تحقق من القيمة المحفوظة
  const { data: readBack } = await sb
    .from('site_material_prices').select('*').eq('id', inserted.id).single();

  // احذف السجل التجريبي
  await sb.from('site_material_prices').delete().eq('id', inserted.id);

  if (readBack?.transport_price == 999 && readBack?.supply_type === 'full_supply') {
    resultEl.innerHTML = `<span style="color:#16a34a">✅ الحفظ والقراءة يعملان بشكل صحيح تماماً!</span><br>
      <span style="color:#64748b;font-size:11px">transport_price=${readBack.transport_price} | supply_type=${readBack.supply_type}</span>`;
  } else {
    resultEl.innerHTML = `<span style="color:#d97706">⚠️ تم الحفظ لكن القيم غير متطابقة: ${JSON.stringify(readBack)}</span>`;
  }
}

async function renderSuppliers() {
  const search=document.getElementById('suppliers-search').value.toLowerCase();
  let rows=await q('suppliers',{eq:{is_active:true},order:'name'});
  if (search) rows=rows.filter(r=>r.name.toLowerCase().includes(search));
  const {data:trucks}=await sb.from('trucks').select('supplier_id').eq('is_active',true);
  const tc={};(trucks||[]).forEach(t=>{tc[t.supplier_id]=(tc[t.supplier_id]||0)+1;});
  document.getElementById('suppliers-tbody').innerHTML=rows.map((r,i)=>`<tr>
    <td class="td-muted">${i+1}</td><td><strong>${r.name}</strong></td>
    <td class="td-muted">${r.phone||'—'}</td><td>${tc[r.id]||0} سيارة</td>
    <td><button class="btn btn-ghost btn-sm" onclick="editSupplier(${r.id})">✏️</button>
    <button class="btn btn-ghost btn-sm" style="color:var(--danger)" onclick="deleteSupplier(${r.id})">🗑</button></td>
  </tr>`).join('')||'<tr><td colspan="5" style="text-align:center;padding:24px;color:var(--muted)">لا يوجد موردون</td></tr>';
}

async function saveSupplier(e) {
  e.preventDefault();
  const id=document.getElementById('supplier-id').value;
  const data={
    name:document.getElementById('supplier-name').value,
    phone:document.getElementById('supplier-phone').value,
    id_number:document.getElementById('supplier-id-number').value,
    bank_name:document.getElementById('supplier-bank-name').value,
    bank_account:document.getElementById('supplier-bank-account').value,
    notes:document.getElementById('supplier-notes').value,
    opening_balance:parseFloat(document.getElementById('supplier-opening-balance').value)||0,
    opening_date:document.getElementById('supplier-opening-date').value||null,
  };
  if (id) await upd('suppliers',data,{id:parseInt(id)});
  else await ins('suppliers',data);
  await loadAllDropdowns(); closeModal('supplier-modal'); renderSuppliers(); toast('✅ تم الحفظ');
}

async function editSupplier(id) {
  const r=await qOne('suppliers',{eq:{id}}); if (!r) return;
  document.getElementById('supplier-id').value=r.id;
  document.getElementById('supplier-name').value=r.name;
  document.getElementById('supplier-phone').value=r.phone||'';
  document.getElementById('supplier-id-number').value=r.id_number||'';
  document.getElementById('supplier-bank-name').value=r.bank_name||'';
  document.getElementById('supplier-bank-account').value=r.bank_account||'';
  document.getElementById('supplier-notes').value=r.notes||'';
  document.getElementById('supplier-opening-balance').value=r.opening_balance||'';
  document.getElementById('supplier-opening-date').value=r.opening_date||'';
  openModal('supplier-modal');
}

async function deleteSupplier(id) {
  if (!confirm('حذف المورد؟')) return;
  await upd('suppliers',{is_active:false},{id}); renderSuppliers(); toast('تم الحذف');
}

async function openMergeSuppliersModal() {
  const {data:suppliers} = await sb.from('suppliers').select('id,name').eq('is_active',true).order('name');
  const opts = (suppliers||[]).map(s=>`<option value="${s.id}">${s.name}</option>`).join('');
  document.getElementById('merge-keep-supplier').innerHTML = opts;
  document.getElementById('merge-remove-supplier').innerHTML = opts;
  if ((suppliers||[]).length > 1) document.getElementById('merge-remove-supplier').selectedIndex = 1;
  document.getElementById('merge-preview').style.display = 'none';
  ['merge-keep-supplier','merge-remove-supplier'].forEach(elId=>{
    document.getElementById(elId).onchange = previewMerge;
  });
  openModal('merge-suppliers-modal');
  await previewMerge();
}

async function previewMerge() {
  const keepId   = parseInt(document.getElementById('merge-keep-supplier').value);
  const removeId = parseInt(document.getElementById('merge-remove-supplier').value);
  const preview  = document.getElementById('merge-preview');
  if (keepId === removeId) { preview.innerHTML='<span style="color:var(--danger)">⚠️ لا يمكن دمج المورد مع نفسه</span>'; preview.style.display='block'; return; }
  const [{data:trucks},{data:payments}] = await Promise.all([
    sb.from('trucks').select('id').eq('supplier_id',removeId).eq('is_active',true),
    sb.from('supplier_payments').select('id').eq('supplier_id',removeId).eq('is_active',true),
  ]);
  preview.innerHTML = `سيتم نقل <strong>${(trucks||[]).length} سيارة</strong> و<strong>${(payments||[]).length} دفعة</strong> من المورد المكرر إلى المورد الأصلي، ثم حذف المورد المكرر.`;
  preview.style.display = 'block';
}

async function confirmMergeSuppliers() {
  const keepId   = parseInt(document.getElementById('merge-keep-supplier').value);
  const removeId = parseInt(document.getElementById('merge-remove-supplier').value);
  if (keepId === removeId) { toast('اختر مورديْن مختلفيْن', true); return; }
  if (!confirm('هل أنت متأكد من دمج المورديْن؟ لا يمكن التراجع.')) return;
  await sb.from('trucks').update({supplier_id: keepId}).eq('supplier_id', removeId);
  await sb.from('supplier_payments').update({supplier_id: keepId}).eq('supplier_id', removeId);
  await sb.from('suppliers').update({is_active: false}).eq('id', removeId);
  closeModal('merge-suppliers-modal');
  renderSuppliers();
  toast('✅ تم دمج المورديْن بنجاح');
}

async function renderTrucks() {
  const search=document.getElementById('trucks-search').value.toLowerCase();
  const {data:rows}=await sb.from('trucks').select('id,tractor_plate,trailer_plate,cubic_capacity,suppliers(name)').eq('is_active',true).order('tractor_plate');
  let r2=rows||[];
  if (search) r2=r2.filter(r=>r.tractor_plate.toLowerCase().includes(search)||r.suppliers?.name?.toLowerCase().includes(search));
  document.getElementById('trucks-tbody').innerHTML=r2.map((r,i)=>`<tr>
    <td class="td-muted">${i+1}</td><td><strong>${r.tractor_plate}</strong></td>
    <td class="td-muted">${r.trailer_plate||'—'}</td><td>${r.cubic_capacity} م³</td>
    <td>${r.suppliers?.name||''}</td>
    <td><button class="btn btn-ghost btn-sm" onclick="editTruck(${r.id})">✏️</button>
    <button class="btn btn-ghost btn-sm" style="color:var(--danger)" onclick="deleteTruck(${r.id})">🗑</button></td>
  </tr>`).join('')||'<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--muted)">لا توجد سيارات</td></tr>';
}

async function saveTruck(e) {
  e.preventDefault();
  const id=document.getElementById('truck-id').value;
  const data={supplier_id:parseInt(document.getElementById('truck-supplier').value),tractor_plate:document.getElementById('truck-tractor').value,trailer_plate:document.getElementById('truck-trailer').value,cubic_capacity:parseFloat(document.getElementById('truck-cubic').value),notes:document.getElementById('truck-notes').value};
  if (id) await upd('trucks',data,{id:parseInt(id)});
  else await ins('trucks',data);
  await loadAllDropdowns(); closeModal('truck-modal'); renderTrucks(); toast('✅ تم الحفظ');
}

async function editTruck(id) {
  const r=await qOne('trucks',{eq:{id}}); if (!r) return;
  document.getElementById('truck-id').value=r.id;
  document.getElementById('truck-supplier').value=r.supplier_id;
  document.getElementById('truck-tractor').value=r.tractor_plate;
  document.getElementById('truck-trailer').value=r.trailer_plate||'';
  document.getElementById('truck-cubic').value=r.cubic_capacity;
  document.getElementById('truck-notes').value=r.notes||'';
  openModal('truck-modal');
}

async function deleteTruck(id) {
  if (!confirm('حذف السيارة؟')) return;
  await upd('trucks',{is_active:false},{id}); renderTrucks(); toast('تم الحذف');
}

async function renderMaterials() {
  const search=document.getElementById('materials-search').value.toLowerCase();
  let rows=await q('materials',{eq:{is_active:true},order:'name'});
  if (search) rows=rows.filter(r=>r.name.toLowerCase().includes(search));
  document.getElementById('materials-tbody').innerHTML=rows.map((r,i)=>`<tr>
    <td class="td-muted">${i+1}</td><td><strong>${r.name}</strong></td>
    <td><span class="badge badge-muted">${r.category||'—'}</span></td>
    <td class="td-muted">${r.unit}</td>
    <td><button class="btn btn-ghost btn-sm" onclick="editMaterial(${r.id})">✏️</button>
    <button class="btn btn-ghost btn-sm" style="color:var(--danger)" onclick="deleteMaterial(${r.id})">🗑</button></td>
  </tr>`).join('');
}

async function saveMaterial(e) {
  e.preventDefault();
  const id=document.getElementById('material-id').value;
  const data={name:document.getElementById('material-name').value,category:document.getElementById('material-category').value,unit:document.getElementById('material-unit').value,notes:document.getElementById('material-notes').value};
  if (id) await upd('materials',data,{id:parseInt(id)});
  else await ins('materials',data);
  await loadAllDropdowns(); closeModal('material-modal'); renderMaterials(); toast('✅ تم الحفظ');
}

async function editMaterial(id) {
  const r=await qOne('materials',{eq:{id}}); if (!r) return;
  document.getElementById('material-id').value=r.id;
  document.getElementById('material-name').value=r.name;
  document.getElementById('material-category').value=r.category||'سن';
  document.getElementById('material-unit').value=r.unit;
  document.getElementById('material-notes').value=r.notes||'';
  openModal('material-modal');
}

async function deleteMaterial(id) {
  const r=await qOne('materials',{eq:{id}}); if (!r) return;
  const {count}=await sb.from('loading_receipts').select('id',{count:'exact',head:true}).eq('material_id',id).eq('is_active',true);
  if (count>0){toast('❌ لا يمكن حذف هذه الخامة — مستخدمة في '+count+' إيصال',true);return;}
  if (!confirm('حذف خامة "'+r.name+'"؟')) return;
  await upd('materials',{is_active:false},{id}); await loadAllDropdowns(); renderMaterials(); toast('تم حذف الخامة');
}

async function renderQuarries() {
  const search=document.getElementById('quarries-search').value.toLowerCase();
  let rows=await q('quarries',{eq:{is_active:true},order:'name'});
  if (search) rows=rows.filter(r=>r.name.toLowerCase().includes(search));
  document.getElementById('quarries-tbody').innerHTML=rows.map((r,i)=>`<tr>
    <td class="td-muted">${i+1}</td><td><strong>${r.name}</strong></td>
    <td><span class="badge ${r.type==='quarry'?'badge-rust':'badge-teal'}">${r.type==='quarry'?'محجر':'كسارة'}</span></td>
    <td class="td-muted">${r.location||'—'}</td><td class="td-muted">${r.contact_name||'—'}</td>
    <td><button class="btn btn-ghost btn-sm" onclick="editQuarry(${r.id})">✏️</button>
    <button class="btn btn-ghost btn-sm" style="color:var(--danger)" onclick="deleteQuarry(${r.id})">🗑</button></td>
  </tr>`).join('')||'<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--muted)">لا توجد كسارات</td></tr>';
}

async function saveQuarry(e) {
  e.preventDefault();
  const id=document.getElementById('quarry-id').value;
  const data={name:document.getElementById('quarry-name').value,type:document.getElementById('quarry-type').value,location:document.getElementById('quarry-location').value,contact_name:document.getElementById('quarry-contact-name').value,contact_phone:document.getElementById('quarry-contact-phone').value,notes:document.getElementById('quarry-notes').value};
  if (id) await upd('quarries',data,{id:parseInt(id)});
  else await ins('quarries',data);
  await loadAllDropdowns(); closeModal('quarry-modal'); renderQuarries(); toast('✅ تم الحفظ');
}

async function editQuarry(id) {
  const r=await qOne('quarries',{eq:{id}}); if (!r) return;
  document.getElementById('quarry-id').value=r.id;
  document.getElementById('quarry-name').value=r.name;
  document.getElementById('quarry-type').value=r.type;
  document.getElementById('quarry-location').value=r.location||'';
  document.getElementById('quarry-contact-name').value=r.contact_name||'';
  document.getElementById('quarry-contact-phone').value=r.contact_phone||'';
  document.getElementById('quarry-notes').value=r.notes||'';
  openModal('quarry-modal');
}

async function deleteQuarry(id) {
  if (!confirm('حذف الكسارة؟')) return;
  await upd('quarries',{is_active:false},{id}); renderQuarries(); toast('تم الحذف');
}

async function populateLedgerFilter() {
  populateSelect('ledger-quarry-filter',[{id:'',name:'كل الكسارات'},..._cache.quarries],'id',r=>r.name,false);
}

async function renderQuarryLedger() {
  const qid=document.getElementById('ledger-quarry-filter').value;
  const from=document.getElementById('ledger-from').value;
  const to=document.getElementById('ledger-to').value;
  let req=sb.from('quarry_ledger').select('entry_date,quantity,unit_price,loading_receipts(receipt_number),quarries(name),materials(name)').eq('is_active',true).order('id',{ascending:false});
  if (qid) req=req.eq('quarry_id',parseInt(qid));
  if (from) req=req.gte('entry_date',from);
  if (to) req=req.lte('entry_date',to);
  const {data:rows}=await req; const r2=rows||[];
  const totalQty=r2.reduce((s,r)=>s+r.quantity,0), totalAmt=r2.reduce((s,r)=>s+r.quantity*r.unit_price,0);
  document.getElementById('ledger-total-qty').textContent=fmt(totalQty);
  document.getElementById('ledger-total-amt').textContent=fmt(totalAmt);
  document.getElementById('ledger-count').textContent=r2.length;
  document.getElementById('ledger-tbody').innerHTML=r2.map(r=>`<tr>
    <td class="td-muted">${r.entry_date}</td><td>${r.loading_receipts?.receipt_number||''}</td>
    <td>${r.quarries?.name||''}</td><td>${r.materials?.name||''}</td>
    <td><strong>${fmt(r.quantity)}</strong></td><td>${fmt(r.unit_price)}</td>
    <td><strong style="color:var(--rust)">${fmt(r.quantity*r.unit_price)}</strong></td>
  </tr>`).join('')||'<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--muted)">لا توجد بيانات</td></tr>';
}

async function renderExpenses() {
  const search=document.getElementById('expenses-search').value.toLowerCase();
  let {data:rows}=await sb.from('expenses').select('id,expense_date,category,description,amount,suppliers(name)').eq('is_active',true).order('id',{ascending:false});
  rows=rows||[];
  if (search) rows=rows.filter(r=>r.description.toLowerCase().includes(search));
  document.getElementById('expenses-tbody').innerHTML=rows.map((r,i)=>`<tr>
    <td class="td-muted">${i+1}</td><td class="td-muted">${r.expense_date}</td>
    <td><span class="badge badge-muted">${r.category}</span></td>
    <td>${r.description}</td><td><strong style="color:var(--danger)">${fmt(r.amount)}</strong></td>
    <td class="td-muted">${r.suppliers?.name||'—'}</td>
    <td><button class="btn btn-ghost btn-sm" style="color:var(--danger)" onclick="deleteExpense(${r.id})">🗑</button></td>
  </tr>`).join('')||'<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--muted)">لا توجد مصروفات</td></tr>';
}

async function saveExpense(e) {
  e.preventDefault();
  await ins('expenses',{category:document.getElementById('expense-category').value,description:document.getElementById('expense-desc').value,amount:parseFloat(document.getElementById('expense-amount').value),expense_date:document.getElementById('expense-date').value,supplier_id:parseInt(document.getElementById('expense-supplier').value)||null,notes:document.getElementById('expense-notes').value});
  closeModal('expense-modal'); renderExpenses(); toast('✅ تم حفظ المصروف');
}

async function deleteExpense(id) {
  if (!confirm('حذف المصروف؟')) return;
  await upd('expenses',{is_active:false},{id}); renderExpenses(); toast('تم الحذف');
}

async function resetInvoiceForm() {
  resetForm('invoice-form');
  document.getElementById('invoice-id').value = '';
  document.getElementById('inv-date').value = today();
  const cnEl = document.getElementById('inv-current-number');
  if (cnEl) cnEl.value = '';
  const titleEl = document.getElementById('invoice-modal-title');
  if (titleEl) titleEl.textContent = 'إنشاء مستخلص / فاتورة';

  // ── توليد رقم مستخلص تلقائي (أعلى رقم + 1) ──
  try {
    const { data: lastInv } = await sb.from('invoices')
      .select('invoice_number')
      .order('id', { ascending: false })
      .limit(10);
    let maxNum = 0;
    for (const inv of (lastInv || [])) {
      const n = parseInt((inv.invoice_number || '').replace(/\D/g, ''), 10);
      if (!isNaN(n) && n > maxNum) maxNum = n;
    }
    const nextNum = maxNum + 1;
    const invNumEl = document.getElementById('inv-number');
    if (invNumEl && !invNumEl.value) invNumEl.value = String(nextNum);
  } catch (_) { /* إذا فشل نتركه فارغاً */ }

  document.getElementById('unbilled-tbody').innerHTML = '<tr><td colspan="6" style="text-align:center;padding:20px;color:var(--muted)">اختر العميل والموقع أولاً</td></tr>';
  // مسح السطور الإضافية
  const container = document.getElementById('inv-extra-rows');
  if (container) container.innerHTML = '';
  _extraRowCount = 0;
  const emptyMsg = document.getElementById('inv-extra-empty');
  if (emptyMsg) emptyMsg.style.display = '';
  // مسح ملخص
  const rcEl = document.getElementById('inv-receipts-cubic-label');  if(rcEl) rcEl.textContent = '0.00 م³';
  const raEl = document.getElementById('inv-receipts-amount-label'); if(raEl) raEl.textContent = '0.00';
  const srEl = document.getElementById('inv-extra-summary-rows');    if(srEl) srEl.innerHTML = '';
  const drEl = document.getElementById('inv-discount-summary-row');  if(drEl) drEl.style.display = 'none';
  document.getElementById('inv-subtotal').textContent = '0.00';
  document.getElementById('inv-tax-amt').textContent  = '0.00';
  document.getElementById('inv-total').textContent    = '0.00';
  loadAllDropdowns();
}

async function loadUnbilledReceipts() {
  const cid=document.getElementById('inv-client').value;
  const sid=document.getElementById('inv-site').value;
  if (!cid){await loadSitesForClient('inv-client','inv-site');return;}
  await loadSitesForClient('inv-client','inv-site');
  if (!sid) return;
  const from=document.getElementById('inv-from').value, to=document.getElementById('inv-to').value;

  // جلب الإيصالات + أسعار البيع للعميل من site_material_prices معاً
  let req=sb.from('loading_receipts')
    .select('id,receipt_number,loading_date,gross_cubic,deduction,deduction_price,transport_price,material_price,supply_type,materials(id,name)')
    .eq('is_billed',false).eq('is_active',true)
    .eq('client_id',parseInt(cid)).eq('site_id',parseInt(sid)).order('loading_date');
  if (from) req=req.gte('loading_date',from);
  if (to)   req=req.lte('loading_date',to);

  const [{data:rows}, {data:priceRows}] = await Promise.all([
    req,
    // جلب أسعار البيع للموقع ده مرتبة بالتاريخ تنازلياً
    sb.from('site_material_prices')
      .select('material_id,supply_type,effective_date,selling_transport_price,selling_material_price,transport_price,material_price')
      .eq('site_id',parseInt(sid))
      .order('effective_date',{ascending:false})
  ]);

  // دالة تجيب سعر البيع لخامة ونوع توريد معين حسب تاريخ الإيصال
  function getSellPrice(matId, supplyType, loadDate) {
    const recs = (priceRows||[]).filter(p =>
      String(p.material_id)===String(matId) &&
      p.supply_type===supplyType &&
      (p.effective_date||'9999-99-99') <= loadDate
    );
    if (!recs.length) return null; // مفيش سعر بيع محدد
    // آخر سعر ساري قبل تاريخ الإيصال
    recs.sort((a,b)=>(b.effective_date||'').localeCompare(a.effective_date||''));
    const r = recs[0];
    return {
      sellT: parseFloat(r.selling_transport_price)||0,
      sellM: parseFloat(r.selling_material_price)||0,
      buyT:  parseFloat(r.transport_price)||0,
      buyM:  parseFloat(r.material_price)||0,
    };
  }

  const hasSell = (priceRows||[]).some(p=>(p.selling_transport_price||0)>0||(p.selling_material_price||0)>0);

  document.getElementById('unbilled-tbody').innerHTML=(rows||[]).length
    ?(rows||[]).map(r=>{
        const net     = r.gross_cubic - r.deduction;
        const dedAmt  = (r.deduction||0)*(r.deduction_price||0);
        const buyTotal = net*(r.transport_price+r.material_price) - dedAmt;

        const sp = getSellPrice(r.materials?.id, r.supply_type, r.loading_date);
        let sellTotal, priceNote, hasSellPrice;

        if (sp && (sp.sellT>0||sp.sellM>0)) {
          sellTotal    = net*(sp.sellT+sp.sellM) - dedAmt;
          hasSellPrice = true;
          priceNote    = `<span style="font-size:10px;color:var(--muted)">شراء: ${fmt(buyTotal)}</span>`;
        } else {
          sellTotal    = buyTotal;
          hasSellPrice = false;
          priceNote    = hasSell
            ? `<span style="font-size:10px;color:var(--danger)" title="لم يُحدد سعر بيع لهذه الخامة/النوع">⚠️ سعر الشراء</span>`
            : `<span style="font-size:10px;color:var(--muted)">بدون سعر بيع</span>`;
        }

        return`<tr style="${!hasSellPrice&&hasSell?'background:#fffbeb':''}">
          <td style="padding:8px 10px"><input type="checkbox" class="receipt-cb"
            value="${r.id}" data-total="${sellTotal}" data-net="${net}"
            data-price="${net>0?sellTotal/net:0}" onchange="calcInvoiceTotal()"></td>
          <td style="padding:8px 10px">${r.receipt_number}</td>
          <td style="padding:8px 10px;color:var(--muted)">${r.loading_date}</td>
          <td style="padding:8px 10px">${r.materials?.name||''}</td>
          <td style="padding:8px 10px">${fmt(net)}</td>
          <td style="padding:8px 10px;font-weight:700;color:${hasSellPrice?'var(--rust)':'var(--ink)'}">
            ${fmt(sellTotal)}<br>${priceNote}
          </td>
        </tr>`;
      }).join('')
    :'<tr><td colspan="6" style="text-align:center;padding:20px;color:var(--muted)">لا توجد إيصالات غير مُفوترة</td></tr>';
}

function toggleAllReceipts(cb) {
  document.querySelectorAll('.receipt-cb').forEach(c=>{c.checked=cb.checked;}); calcInvoiceTotal();
}

let _extraRowCount = 0;

function addExtraRow() {
  const container = document.getElementById('inv-extra-rows');
  const emptyMsg  = document.getElementById('inv-extra-empty');
  if (emptyMsg) emptyMsg.style.display = 'none';
  const idx = _extraRowCount++;
  const matOptions = (_cache.materials||[]).map(m=>`<option value="${m.id}">${m.name}</option>`).join('');
  const row = document.createElement('div');
  row.id = `extra-row-${idx}`;
  row.style.cssText = 'display:grid;grid-template-columns:2fr 1fr 1fr auto;gap:8px;align-items:end;margin-bottom:8px';
  row.innerHTML = `
    <div class="field" style="margin:0">
      <label style="font-size:11px">الخامة</label>
      <select class="extra-mat" onchange="calcInvoiceTotal()" style="font-size:12.5px;padding:7px 10px;border:1.5px solid var(--sand-dd);border-radius:8px;font-family:inherit;background:#fff">
        <option value="">-- بدون --</option>${matOptions}
      </select>
    </div>
    <div class="field" style="margin:0">
      <label style="font-size:11px">الكمية م³</label>
      <input type="number" class="extra-cubic" placeholder="0" step="0.01" min="0" oninput="calcInvoiceTotal()" style="font-size:12.5px;padding:7px 10px;border:1.5px solid var(--sand-dd);border-radius:8px;font-family:inherit;width:100%;outline:none">
    </div>
    <div class="field" style="margin:0">
      <label style="font-size:11px">سعر الوحدة</label>
      <input type="number" class="extra-price" placeholder="0" step="0.01" min="0" oninput="calcInvoiceTotal()" style="font-size:12.5px;padding:7px 10px;border:1.5px solid var(--sand-dd);border-radius:8px;font-family:inherit;width:100%;outline:none">
    </div>
    <button type="button" onclick="removeExtraRow('extra-row-${idx}')"
      style="background:#fee2e2;color:var(--danger);border:none;border-radius:6px;width:28px;height:34px;font-size:16px;cursor:pointer;flex-shrink:0;margin-bottom:1px">✕</button>
  `;
  container.appendChild(row);
  calcInvoiceTotal();
}

function removeExtraRow(id) {
  document.getElementById(id)?.remove();
  const container = document.getElementById('inv-extra-rows');
  if (!container.children.length) {
    const emptyMsg = document.getElementById('inv-extra-empty');
    if (emptyMsg) emptyMsg.style.display = '';
  }
  calcInvoiceTotal();
}

function getExtraRows() {
  return [...document.querySelectorAll('#inv-extra-rows > div')].map(row => ({
    matId:   parseInt(row.querySelector('.extra-mat')?.value||0)||null,
    matName: row.querySelector('.extra-mat')?.options[row.querySelector('.extra-mat')?.selectedIndex]?.text||'',
    cubic:   parseFloat(row.querySelector('.extra-cubic')?.value||0)||0,
    price:   parseFloat(row.querySelector('.extra-price')?.value||0)||0,
  })).filter(r => r.cubic > 0);
}

function calcInvoiceTotal() {
  const checked = [...document.querySelectorAll('.receipt-cb:checked')];
  const receiptsCubic = checked.reduce((s,c) => s + parseFloat(c.dataset.net||0), 0);
  const receiptsAmt   = checked.reduce((s,c) => s + parseFloat(c.dataset.total||0), 0);

  const extraRows = getExtraRows();
  const extraAmt  = extraRows.reduce((s,r) => s + r.cubic * r.price, 0);

  const subtotal = receiptsAmt + extraAmt;
  const disc     = parseFloat(document.getElementById('inv-discount')?.value||0);
  const tax      = parseFloat(document.getElementById('inv-tax')?.value||0);
  const taxAmt   = (subtotal - disc) * tax / 100;
  const total    = subtotal - disc - taxAmt;

  // receipts summary
  const rcEl = document.getElementById('inv-receipts-cubic-label');
  const raEl = document.getElementById('inv-receipts-amount-label');
  if (rcEl) rcEl.textContent = fmt(receiptsCubic) + ' م³';
  if (raEl) raEl.textContent = fmt(receiptsAmt);

  // extra rows summary
  const sumContainer = document.getElementById('inv-extra-summary-rows');
  if (sumContainer) {
    sumContainer.innerHTML = extraRows.map(r => {
      const label = (r.matName && r.matName !== '-- بدون --') ? `كمية إضافية (${r.matName}):` : 'كمية إضافية:';
      return `
        <div style="display:flex;justify-content:space-between;margin-bottom:4px;padding-bottom:4px;border-bottom:1px solid var(--sand-dd)">
          <span style="color:var(--stone-d)">${label}</span>
          <span style="font-weight:600">${fmt(r.cubic)} م³</span>
        </div>
        <div style="display:flex;justify-content:space-between;margin-bottom:6px">
          <span style="color:var(--muted);font-size:12px">إجمالي سعر الإضافي:</span>
          <span>${fmt(r.cubic * r.price)}</span>
        </div>`;
    }).join('');
  }

  // discount row
  const discRow = document.getElementById('inv-discount-summary-row');
  const discLbl = document.getElementById('inv-discount-label');
  if (discRow) discRow.style.display = disc > 0 ? 'flex' : 'none';
  if (discLbl) discLbl.textContent = fmt(disc);

  document.getElementById('inv-subtotal').textContent = fmt(subtotal);
  document.getElementById('inv-tax-amt').textContent  = fmt(taxAmt);
  document.getElementById('inv-total').textContent    = fmt(total);
}

async function saveInvoice(e) {
  e.preventDefault();
  const checked    = [...document.querySelectorAll('.receipt-cb:checked')];
  const extraRows  = getExtraRows();
  if (!checked.length && !extraRows.length) { toast('اختر إيصالاً واحداً على الأقل أو أدخل كمية إضافية', true); return; }

  const receiptsAmt = checked.reduce((s,c) => s + parseFloat(c.dataset.total||0), 0);
  const extraAmt    = extraRows.reduce((s,r) => s + r.cubic * r.price, 0);
  const subtotal    = receiptsAmt + extraAmt;
  const disc        = parseFloat(document.getElementById('inv-discount').value||0);
  const tax         = parseFloat(document.getElementById('inv-tax').value||0);
  const existingId  = document.getElementById('invoice-id').value;

  const currentNumVal = (document.getElementById('inv-current-number')?.value || '').trim();
  const invData = {
    invoice_number: document.getElementById('inv-number').value,
    client_id:      parseInt(document.getElementById('inv-client').value),
    site_id:        parseInt(document.getElementById('inv-site').value),
    invoice_type:   document.getElementById('inv-type').value,
    issue_date:     document.getElementById('inv-date').value,
    period_from:    document.getElementById('inv-from').value || null,
    period_to:      document.getElementById('inv-to').value   || null,
    subtotal, discount: disc, tax_rate: tax,
    notes: document.getElementById('inv-notes').value,
    ...(currentNumVal ? { current_number: currentNumVal } : {})
  };

  let invId;

  if (existingId) {
    // ── وضع التعديل ──
    invId = parseInt(existingId);
    const { error } = await sb.from('invoices').update(invData).eq('id', invId);
    if (error) { toast('خطأ في التحديث: ' + error.message, true); return; }

    // جلب الإيصالات القديمة وإعادتها unbilled أولاً
    const { data: oldItems } = await sb.from('invoice_items')
      .select('receipt_id')
      .eq('invoice_id', invId)
      .not('receipt_id', 'is', null);
    for (const it of (oldItems||[])) {
      await upd('loading_receipts', { is_billed: false }, { id: it.receipt_id });
    }
    // حذف العناصر القديمة
    await sb.from('invoice_items').delete().eq('invoice_id', invId);
  } else {
    // ── وضع الإنشاء ── تحقق من تكرار الرقم أولاً
    const { data: existing } = await sb.from('invoices')
      .select('id')
      .eq('invoice_number', invData.invoice_number)
      .limit(1);
    if (existing && existing.length > 0) {
      toast('\u274c \u0631\u0642\u0645 \u0627\u0644\u0645\u0633\u062a\u062e\u0644\u0635 "' + invData.invoice_number + '" \u0645\u0633\u062a\u062e\u062f\u0645 \u0645\u0633\u0628\u0642\u0627\u064b \u2014 \u0627\u062e\u062a\u0631 \u0631\u0642\u0645\u0627\u064b \u0622\u062e\u0631', true);
      return;
    }
    const inv = await ins('invoices', invData);
    if (!inv) return;
    invId = inv.id;
  }

  // حفظ الإيصالات المحددة
  for (const c of checked) {
    const net = parseFloat(c.dataset.net), price = net > 0 ? parseFloat(c.dataset.total) / net : 0;
    await ins('invoice_items', { invoice_id: invId, receipt_id: parseInt(c.value), net_cubic: net, unit_price: price });
    await upd('loading_receipts', { is_billed: true }, { id: parseInt(c.value) });
  }

  // حفظ الكميات الإضافية — receipt_id=null هو المعرّف
  for (const r of extraRows) {
    if (r.cubic <= 0) continue;
    const item = { invoice_id: invId, receipt_id: null, net_cubic: r.cubic, unit_price: r.price };
    if (r.matId) item.material_id = r.matId;
    await ins('invoice_items', item);
  }

  closeModal('invoice-modal');
  renderInvoices();
  refreshDashboard();
  toast(existingId ? '✅ تم تحديث الفاتورة' : '✅ تم إنشاء الفاتورة');
}

async function renderInvoices() {
  const search    = document.getElementById('invoices-search').value.toLowerCase();
  const statusF   = document.getElementById('invoices-status-filter').value;
  const clientF   = document.getElementById('inv-filter-client')?.value || '';
  const fromF     = document.getElementById('inv-filter-from')?.value  || '';
  const toF       = document.getElementById('inv-filter-to')?.value    || '';

  let req = sb.from('invoices').select('id,invoice_number,issue_date,invoice_type,period_from,period_to,subtotal,discount,tax_rate,paid_amount,status,clients(id,name),sites(name)').eq('is_active',true).order('id',{ascending:false});
  if (statusF)  req = req.eq('status', statusF);
  if (clientF)  req = req.eq('client_id', parseInt(clientF));
  if (fromF)    req = req.gte('issue_date', fromF);
  if (toF)      req = req.lte('issue_date', toF);
  let {data:rows} = await req; rows = rows||[];
  if (search) rows = rows.filter(r => r.invoice_number.toLowerCase().includes(search) || r.clients?.name?.toLowerCase().includes(search));

  // ── إحصائيات نتيجة البحث ──
  const hasFilter = clientF || fromF || toF || statusF || search;
  const statsEl   = document.getElementById('inv-search-stats');
  const printBtn  = document.getElementById('inv-print-results-btn');
  const countBadge= document.getElementById('invoices-count-badge');
  if (statsEl) statsEl.style.display = hasFilter ? '' : 'none';
  if (printBtn) printBtn.style.display = hasFilter ? '' : 'none';

  const totTotal    = rows.reduce((s,r) => s + (r.subtotal - r.discount) * (1 - r.tax_rate/100), 0);
  const totPaid     = rows.reduce((s,r) => s + r.paid_amount, 0);
  const totRemain   = totTotal - totPaid;
  if (hasFilter) {
    document.getElementById('inv-stat-count').textContent     = rows.length;
    document.getElementById('inv-stat-total').textContent     = fmt(totTotal);
    document.getElementById('inv-stat-paid').textContent      = fmt(totPaid);
    document.getElementById('inv-stat-remaining').textContent = fmt(totRemain);
  }
  if (countBadge) countBadge.textContent = rows.length + ' فاتورة';

  const statusLabels = {draft:'مسودة',sent:'مُرسلة',partial:'جزئي',paid:'مدفوعة',cancelled:'ملغية'};
  const statusBadges = {draft:'badge-muted',sent:'badge-teal',partial:'badge-gold',paid:'badge-success',cancelled:'badge-danger'};

  // حفظ نتائج البحث للطباعة
  window._invoicesPrintData = { rows, clientF, fromF, toF, statusF, search, totTotal, totPaid, totRemain };

  document.getElementById('invoices-tbody').innerHTML = rows.map((r,i) => {
    const total = (r.subtotal - r.discount) * (1 - r.tax_rate/100), remaining = total - r.paid_amount;
    return `<tr>
    <td class="td-muted">${i+1}</td><td><strong>${r.invoice_number}</strong>${r.current_number ? `<br><span style="font-size:11px;color:var(--teal);font-weight:600">📌 جاري رقم: ${r.current_number}</span>` : ''}</td>
    <td class="td-muted">${r.issue_date}</td><td>${r.clients?.name||''}</td><td>${r.sites?.name||''}</td>
    <td class="td-muted">${r.period_from||'—'} ${r.period_to?'→ '+r.period_to:''}</td>
    <td><strong>${fmt(total)}</strong></td><td>${fmt(r.paid_amount)}</td>
    <td style="color:${remaining>0?'var(--danger)':'var(--success)'}"><strong>${fmt(remaining)}</strong></td>
    <td><span class="badge ${statusBadges[r.status]||'badge-muted'}">${statusLabels[r.status]||r.status}</span></td>
    <td><button class="btn btn-ghost btn-sm" onclick="printInvoice(${r.id})" title="طباعة">🖨</button>
    <button class="btn btn-ghost btn-sm" onclick="editInvoice(${r.id})" title="تعديل" style="color:var(--rust)">✏️</button>
    <button class="btn btn-ghost btn-sm btn-success" onclick="registerPayment(${r.id},'${r.invoice_number}',${remaining})" title="تسجيل دفعة">💰</button>
    <button class="btn btn-ghost btn-sm" onclick="deleteInvoice(${r.id},'${r.invoice_number}')" title="حذف" style="color:var(--danger)">🗑️</button></td>
  </tr>`;
  }).join('') || '<tr><td colspan="11" style="text-align:center;padding:24px;color:var(--muted)">لا توجد فواتير تطابق البحث</td></tr>';
}

function resetInvoicesFilter() {
  document.getElementById('inv-filter-client').value   = '';
  document.getElementById('inv-filter-from').value     = '';
  document.getElementById('inv-filter-to').value       = '';
  document.getElementById('invoices-status-filter').value = '';
  document.getElementById('invoices-search').value     = '';
  renderInvoices();
}

function printInvoicesResults() {
  const d = window._invoicesPrintData;
  if (!d || !d.rows.length) { toast('لا توجد نتائج للطباعة', true); return; }

  const clientSel  = document.getElementById('inv-filter-client');
  const clientName = clientSel.value ? clientSel.options[clientSel.selectedIndex]?.text : 'كل العملاء';
  const settings   = _cache.settings || {};
  const companyName = settings.company_name || 'نظام توريدات مواد البناء';

  // حساب إجماليات الأعمدة الثلاثة
  let grandPreTax = 0, grandTaxAmt = 0, grandNet = 0;
  d.rows.forEach(r => {
    const preTax = (r.subtotal || 0) - (r.discount || 0);   // إجمالي قبل الضريبة
    const taxAmt = preTax * ((r.tax_rate || 0) / 100);       // قيمة الضريبة
    const net    = preTax - taxAmt;                           // صافي الفاتورة
    grandPreTax += preTax;
    grandTaxAmt += taxAmt;
    grandNet    += net;
  });

  const rows = d.rows.map((r, i) => {
    const preTax = (r.subtotal || 0) - (r.discount || 0);
    const taxAmt = preTax * ((r.tax_rate || 0) / 100);
    const net    = preTax - taxAmt;
    return `<tr>
      <td class="c">${i + 1}</td>
      <td><strong>${r.invoice_number}</strong></td>
      <td class="c">${r.issue_date}</td>
      <td>${r.clients?.name || ''}</td>
      <td>${r.sites?.name || ''}</td>
      <td class="n">${fmt(preTax)}</td>
      <td class="n tax">${r.tax_rate > 0 ? fmt(taxAmt) : '—'}</td>
      <td class="n net"><strong>${fmt(net)}</strong></td>
    </tr>`;
  }).join('');

  const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8">
<title>كشف المستخلصات والفواتير</title>
<style>
  @page { size: A4 landscape; margin: 14mm 12mm; }
  * { box-sizing:border-box; margin:0; padding:0; }
  body { font-family:'Segoe UI',Tahoma,Arial,sans-serif; font-size:12px; color:#1e293b; direction:rtl; }

  /* ── رأس الصفحة ── */
  .header { display:flex; align-items:flex-end; justify-content:space-between; margin-bottom:14px; padding-bottom:10px; border-bottom:3px solid #1A2C52; }
  .header h1 { font-size:17px; font-weight:700; color:#1A2C52; margin-bottom:3px; }
  .header .sub { font-size:11px; color:#64748B; }
  .header .meta { text-align:left; font-size:11px; color:#475569; line-height:1.7; }

  /* ── شريط معلومات البحث ── */
  .info-bar { display:flex; gap:0; border:1px solid #CBD5E1; border-radius:8px; overflow:hidden; margin-bottom:14px; font-size:11px; }
  .info-bar .ib { flex:1; padding:8px 12px; border-left:1px solid #CBD5E1; }
  .info-bar .ib:last-child { border-left:none; }
  .info-bar .ib .lbl { color:#64748B; font-size:10px; font-weight:700; margin-bottom:2px; text-transform:uppercase; letter-spacing:.3px; }
  .info-bar .ib .val { font-weight:700; color:#1A2C52; font-size:12px; }

  /* ── بطاقات الإجماليات ── */
  .totals-row { display:grid; grid-template-columns:repeat(4,1fr); gap:10px; margin-bottom:16px; }
  .tot-box { border:1.5px solid #DDE5F5; border-radius:8px; padding:9px 14px; }
  .tot-box .tl { font-size:10px; color:#64748B; font-weight:700; margin-bottom:3px; }
  .tot-box .tv { font-size:15px; font-weight:700; color:#1A2C52; }
  .tot-box.tax  { border-color:#FDE68A; background:#FFFBEB; }
  .tot-box.tax  .tv { color:#B45309; }
  .tot-box.net  { border-color:#BBF7D0; background:#F0FDF4; }
  .tot-box.net  .tv { color:#15803D; }
  .tot-box.cnt  { border-color:#BFDBFE; background:#EFF6FF; }
  .tot-box.cnt  .tv { color:#1D4ED8; }

  /* ── الجدول ── */
  table { width:100%; border-collapse:collapse; font-size:11.5px; }
  thead th { background:#1A2C52; color:#fff; padding:8px 10px; text-align:right; font-weight:600; white-space:nowrap; font-size:11px; }
  thead th.n { text-align:left; }
  tbody tr:nth-child(even) { background:#F8FAFF; }
  tbody td { padding:7px 10px; border-bottom:1px solid #E2E8F0; vertical-align:middle; }
  tbody td.c { text-align:center; color:#94A3B8; }
  tbody td.n { text-align:left; }
  tbody td.tax { color:#B45309; }
  tbody td.net { color:#15803D; }
  tfoot tr td { background:#1A2C52; color:#fff; font-weight:700; padding:9px 10px; font-size:12px; }
  tfoot tr td.n { text-align:left; }
  tfoot tr td.tax { background:#92400E; }
  tfoot tr td.net { background:#14532D; font-size:13px; }

  @media print { body { print-color-adjust:exact; -webkit-print-color-adjust:exact; } }
</style>
</head>
<body>
  <div class="header">
    <div>
      <h1>📋 كشف المستخلصات والفواتير</h1>
      <div class="sub">${companyName}</div>
    </div>
    <div class="meta">
      <div>تاريخ الطباعة: ${new Date().toLocaleDateString('ar-EG', {year:'numeric',month:'long',day:'numeric'})}</div>
      <div>الوقت: ${new Date().toLocaleTimeString('ar-EG')}</div>
    </div>
  </div>

  <div class="info-bar">
    <div class="ib"><div class="lbl">العميل</div><div class="val">${clientName}</div></div>
    <div class="ib"><div class="lbl">من تاريخ</div><div class="val">${d.fromF || '—'}</div></div>
    <div class="ib"><div class="lbl">إلى تاريخ</div><div class="val">${d.toF || '—'}</div></div>
    <div class="ib"><div class="lbl">عدد الفواتير</div><div class="val">${d.rows.length} فاتورة</div></div>
  </div>

  <div class="totals-row">
    <div class="tot-box cnt">
      <div class="tl">عدد الفواتير</div>
      <div class="tv">${d.rows.length}</div>
    </div>
    <div class="tot-box">
      <div class="tl">إجمالي قبل الضريبة</div>
      <div class="tv">${fmt(grandPreTax)} ج</div>
    </div>
    <div class="tot-box tax">
      <div class="tl">إجمالي خصم الضرائب</div>
      <div class="tv">${fmt(grandTaxAmt)} ج</div>
    </div>
    <div class="tot-box net">
      <div class="tl">إجمالي صافي الفواتير</div>
      <div class="tv">${fmt(grandNet)} ج</div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th style="width:32px">#</th>
        <th>رقم الفاتورة</th>
        <th>تاريخ الإصدار</th>
        <th>العميل</th>
        <th>الموقع</th>
        <th class="n">إجمالي الفاتورة</th>
        <th class="n">خصم الضريبة</th>
        <th class="n">صافي الفاتورة</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
    <tfoot>
      <tr>
        <td colspan="5">الإجمالي الكلي &nbsp;(${d.rows.length} فاتورة)</td>
        <td class="n">${fmt(grandPreTax)} ج</td>
        <td class="n tax">${fmt(grandTaxAmt)} ج</td>
        <td class="n net">${fmt(grandNet)} ج</td>
      </tr>
    </tfoot>
  </table>
</body>
</html>`;

  const win = window.open('', '_blank');
  win.document.write(html);
  win.document.close();
  win.onload = () => win.print();
}

async function registerPayment(invId,invNum,remaining) {
  const amount=prompt(`تسجيل دفعة للفاتورة ${invNum}\nالمتبقي: ${fmt(remaining)}\nأدخل المبلغ:`);
  if (!amount) return;
  const paid=parseFloat(amount);
  if (isNaN(paid)||paid<=0){toast('مبلغ غير صحيح',true);return;}
  await ins('payments',{invoice_id:invId,amount:paid,payment_date:today()});
  const inv=await qOne('invoices',{eq:{id:invId}});
  if (inv){const newPaid=(inv.paid_amount||0)+paid,total=(inv.subtotal-inv.discount)*(1-inv.tax_rate/100),newStatus=newPaid>=total?'paid':newPaid>0?'partial':inv.status;await upd('invoices',{paid_amount:newPaid,status:newStatus},{id:invId});}
  renderInvoices(); toast('✅ تم تسجيل الدفعة');
}


async function editInvoice(id) {
  await loadAllDropdowns();
  resetInvoiceForm();
  const inv = await qOne('invoices', { select: '*', eq: { id } });
  if (!inv) return;

  // تحميل العناصر — نميّز الإضافي بـ receipt_id = null
  const { data: items } = await sb.from('invoice_items')
    .select('id,net_cubic,unit_price,receipt_id,material_id,materials(name),loading_receipts(receipt_number,loading_date,materials(name))')
    .eq('invoice_id', id);

  // ملء الحقول الأساسية
  document.getElementById('invoice-id').value      = inv.id;
  document.getElementById('inv-number').value      = inv.invoice_number;
  document.getElementById('inv-date').value        = inv.issue_date;
  document.getElementById('inv-type').value        = inv.invoice_type;
  document.getElementById('inv-from').value        = inv.period_from || '';
  document.getElementById('inv-to').value          = inv.period_to   || '';
  document.getElementById('inv-discount').value    = inv.discount    || 0;
  document.getElementById('inv-tax').value         = inv.tax_rate    || 0;
  document.getElementById('inv-notes').value       = inv.notes       || '';
  const cnEl2 = document.getElementById('inv-current-number');
  if (cnEl2) cnEl2.value = inv.current_number || '';
  document.getElementById('invoice-modal-title').textContent = '✏️ تعديل مستخلص / فاتورة';

  // تحميل العميل ثم الموقع ثم الإيصالات
  document.getElementById('inv-client').value = inv.client_id;
  await loadSitesForClient('inv-client', 'inv-site');
  document.getElementById('inv-site').value = inv.site_id;
  await loadUnbilledReceipts();

  // فصل الإيصالات عن الكميات الإضافية
  const receiptItems = (items || []).filter(i => i.receipt_id != null);
  const extraItems   = (items || []).filter(i => i.receipt_id == null);

  // إضافة إيصالات الفاتورة للجدول وتحديدها
  for (const it of receiptItems) {
    let cb = document.querySelector(`.receipt-cb[value="${it.receipt_id}"]`);
    if (!cb) {
      const tbody = document.getElementById('unbilled-tbody');
      const net   = it.net_cubic;
      const total = it.net_cubic * it.unit_price;
      const matName = it.loading_receipts?.materials?.name || '';
      const tr = document.createElement('tr');
      tr.style.background = '#f0fff4';
      tr.innerHTML = `
        <td style="padding:8px 10px"><input type="checkbox" class="receipt-cb"
          value="${it.receipt_id}" data-total="${total}" data-net="${net}"
          data-price="${it.unit_price}" onchange="calcInvoiceTotal()"></td>
        <td style="padding:8px 10px">${it.loading_receipts?.receipt_number||'—'}</td>
        <td style="padding:8px 10px;color:var(--muted)">${it.loading_receipts?.loading_date||''}</td>
        <td style="padding:8px 10px">${matName}</td>
        <td style="padding:8px 10px">${fmt(net)}</td>
        <td style="padding:8px 10px;font-weight:700;color:var(--rust)">${fmt(total)}</td>`;
      tbody.appendChild(tr);
      cb = tr.querySelector('.receipt-cb');
    }
    cb.checked = true;
  }

  // تحميل الكميات الإضافية
  for (const it of extraItems) {
    addExtraRow();
    const rows = document.querySelectorAll('#inv-extra-rows > div');
    const lastRow = rows[rows.length - 1];
    if (lastRow) {
      const matSel  = lastRow.querySelector('.extra-mat');
      if (matSel && it.material_id) matSel.value = it.material_id;
      const cubicIn = lastRow.querySelector('.extra-cubic');
      if (cubicIn) cubicIn.value = it.net_cubic;
      const priceIn = lastRow.querySelector('.extra-price');
      if (priceIn) priceIn.value = it.unit_price;
    }
  }

  calcInvoiceTotal();
  openModal('invoice-modal');
}

async function deleteInvoice(id, invNumber) {
  if (!confirm(`هل تريد حذف الفاتورة ${invNumber} نهائياً؟\nسيتم إلغاء تفويتر الإيصالات المرتبطة بها وإعادتها للإيصالات غير المُفوترة.`)) return;

  // جلب الإيصالات المرتبطة
  const { data: items } = await sb.from('invoice_items')
    .select('receipt_id')
    .eq('invoice_id', id)
    .not('receipt_id', 'is', null);

  // إعادة الإيصالات لـ is_billed = false
  const receiptIds = (items || []).map(i => i.receipt_id);
  for (const rid of receiptIds) {
    await upd('loading_receipts', { is_billed: false }, { id: rid });
  }

  // حذف العناصر والمدفوعات والفاتورة
  await sb.from('invoice_items').delete().eq('invoice_id', id);
  await sb.from('payments').delete().eq('invoice_id', id);
  await sb.from('invoices').delete().eq('id', id);

  renderInvoices();
  refreshDashboard();
  toast(`✅ تم حذف الفاتورة ${invNumber} وإعادة إيصالاتها`);
}
async function getPrintStyles() {
  const color = await getSetting('company_print_color','#2563EB');
  return `
    @import url('https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@300;400;500;600;700&display=swap');
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:'IBM Plex Sans Arabic',Tahoma,Arial,sans-serif;direction:rtl;background:#fff;color:#1a1a2e;font-size:11px;line-height:1.4}
    .print-page{max-width:900px;margin:0 auto;padding:10px}

    /* ── هيدر الشركة ── */
    .print-header{display:flex;justify-content:space-between;align-items:stretch;padding-bottom:8px;border-bottom:2px solid ${color};margin-bottom:10px}
    .print-header-logo{display:flex;align-items:stretch;min-width:120px;max-width:180px}
    .print-header-logo img{width:100%;height:100%;object-fit:contain;border-radius:6px;display:block}
    .logo-icon{width:80px;height:80px;background:#4A90D9;border-radius:8px;display:flex;align-items:center;justify-content:center;font-size:28px;color:#fff;flex-shrink:0}
    .company-name{font-size:15px;font-weight:700;color:${color};line-height:1.2}
    .company-sub{font-size:11px;color:#5a7a99;margin-top:2px}
    .print-header-info{text-align:left;font-size:12px;color:#4a6080;line-height:2}

    /* ── شريط العنوان ── */
    .doc-title-bar{background:#4A90D9;color:#fff;padding:6px 14px;border-radius:6px;margin-bottom:10px;display:flex;justify-content:space-between;align-items:center}
    .doc-title-bar h2{font-size:13px;font-weight:700;margin:0}
    .doc-title-bar .doc-meta{font-size:11.5px;opacity:.9;text-align:left;line-height:1.7}

    /* ── بطاقات المعلومات ── */
    .info-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:6px;margin-bottom:8px}
    .info-card{background:#EDF5FF;border:1px solid #C5DEFF;border-radius:6px;padding:6px 10px}
    .info-card-label{font-size:10px;color:#5a7a99;font-weight:600;margin-bottom:3px;text-transform:uppercase;letter-spacing:.4px}
    .info-card-value{font-size:12px;font-weight:700;color:#1a3a6e}

    /* ── إحصائيات ── */
    .stats-bar{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:6px;margin-bottom:8px}
    .stat-box{background:#EDF5FF;border:1px solid #C5DEFF;border-radius:6px;padding:6px 10px;text-align:center}
    .stat-box-label{font-size:10px;color:#5a7a99;margin-bottom:4px}
    .stat-box-value{font-size:13px;font-weight:700;color:${color}}

    /* ── الجداول ── */
    table{width:100%;border-collapse:collapse;margin-bottom:8px;font-size:10.5px}
    thead tr{background:#4A90D9;color:#fff}
    thead th{padding:4px 6px;font-weight:600;text-align:right;border:1px solid #4A90D9;white-space:nowrap}
    tbody tr:nth-child(even){background:#F0F8FF}
    tbody tr:nth-child(odd){background:#ffffff}
    tbody td{padding:3px 5px;border:1px solid #C5DEFF;vertical-align:middle;color:#1a2a3a}
    tbody td.td-muted{color:#5a7a99}
    tfoot tr,tr.total-row{background:#DBEEFF;font-weight:700}
    tfoot td,tr.total-row td{padding:4px 6px;border:1px solid #C5DEFF;color:#1a3a6e}

    /* ── الـ badges ── */
    .badge{display:inline-block;padding:2px 8px;border-radius:20px;font-size:10px;font-weight:600;border:1px solid rgba(0,0,0,.08)}

    /* ── صندوق الإجمالي ── */
    .totals-box{background:#EDF5FF;border:1.5px solid #C5DEFF;border-radius:8px;padding:8px 14px;margin-top:8px;min-width:230px}
    .totals-row{display:flex;justify-content:space-between;padding:5px 0;border-bottom:1px solid #C5DEFF;font-size:13px}
    .totals-row:last-child{border-bottom:none;font-size:15px;font-weight:700;color:${color};padding-top:10px;margin-top:4px}

    /* ── ملاحظات ── */
    .notes-box{background:#EDF5FF;border:1px solid #C5DEFF;border-radius:8px;padding:10px 14px;margin-top:14px;font-size:12px;color:#1a3a6e}

    /* ── توقيعات ── */
    .sig-row{display:flex;justify-content:space-between;margin-top:20px;padding-top:0}
    .sig-box{text-align:center;width:170px}
    .sig-line{border-top:1.5px solid #a0b8cc;margin-top:38px;padding-top:7px;font-size:12px;color:#5a7a99}

    /* ── فوتر ── */
    .print-footer{display:none}

    @media print{@page{size:A4;margin:0.5cm 0.8cm}body{-webkit-print-color-adjust:exact;print-color-adjust:exact}.print-footer{display:none!important}}
  `;
}

async function buildPrintHeader() {
  return `<div class="print-header" style="display:block;padding:0;margin-bottom:12px;border-bottom:none">
    <img src="data:image/jpeg;base64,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" alt="header" style="width:100%;height:auto;display:block;border-radius:6px">
  </div>`;
}

async function openPrintWindow(title, contentFn) {
  // افتح الـ window قبل أي async عشان المتصفح ميبلوكهاش
  const w = window.open('','_blank');
  if (!w) { toast('⚠️ المتصفح حجب نافذة الطباعة — اضغط السماح لـ popups', true); return; }
  w.document.write(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><title>${title}</title><style>body{font-family:Tahoma,sans-serif;direction:rtl;text-align:center;padding:40px;color:#555}h3{color:#8B4513}</style></head><body><h3>⏳ جاري تحضير المستند...</h3></body></html>`);
  const styles  = await getPrintStyles();
  const header  = await buildPrintHeader();
  const content = await contentFn();
  const printDate = new Date().toLocaleDateString('ar-EG',{year:'numeric',month:'long',day:'numeric'});
  w.document.open();
  w.document.write(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><title>${title}</title><style>${styles}</style></head><body><div class="print-page">${header}${content}</div><script>window.onload=()=>window.print();<\/script></body></html>`);
  w.document.close();
}

async function printInvoice(id) {
  const inv = await qOne('invoices',{select:'*,clients(name,phone,address,tax_number),sites(name,location)',eq:{id}});
  if (!inv) return;
  const {data:items} = await sb.from('invoice_items')
    .select('net_cubic,unit_price,receipt_id,material_id,loading_receipts(receipt_number,loading_date,materials(name))')
    .eq('invoice_id',id);
  const receiptItems = (items||[]).filter(i => i.receipt_id != null);
  const extraItems   = (items||[]).filter(i => i.receipt_id == null);
  // جلب أسماء الخامات للكميات الإضافية
  const extraMatIds = [...new Set(extraItems.map(i=>i.material_id).filter(Boolean))];
  const matNameMap = {};
  if (extraMatIds.length) {
    const {data:mats} = await sb.from('materials').select('id,name').in('id', extraMatIds);
    (mats||[]).forEach(m => { matNameMap[m.id] = m.name; });
  }
  extraItems.forEach(it => { it._matName = matNameMap[it.material_id] || null; });
  console.log('DEBUG extraItems:', JSON.stringify(extraItems.map(i=>({material_id:i.material_id,_matName:i._matName,net_cubic:i.net_cubic}))));
  console.log('DEBUG matNameMap:', JSON.stringify(matNameMap));
  const subtotal = inv.subtotal||0;
  const disc     = inv.discount||0;
  const taxAmt   = (subtotal-disc)*(inv.tax_rate||0)/100;
  const total    = subtotal - disc - taxAmt;
  const remaining = total - (inv.paid_amount||0);
  const color    = await getSetting('company_print_color','#2563EB');
  const statusL  = {draft:'مسودة',sent:'مُرسلة',partial:'سداد جزئي',paid:'مدفوعة بالكامل',cancelled:'ملغية'};

  // ── بناء ملخص الخامات (خامة + سعر = سطر مستقل) ──
  const matSummary = {};
  receiptItems.forEach(it => {
    const matName = it.loading_receipts?.materials?.name || 'غير محدد';
    const key = matName + '||' + it.unit_price;
    if (!matSummary[key]) matSummary[key] = { mat: matName, price: it.unit_price, qty: 0, total: 0, isExtra: false };
    matSummary[key].qty   += it.net_cubic;
    matSummary[key].total += it.net_cubic * it.unit_price;
  });
  extraItems.forEach((it, idx) => {
    const matName = it._matName || it.materials?.name || 'كمية إضافية';
    const key = '__extra__' + matName + '||' + it.unit_price;
    if (!matSummary[key]) matSummary[key] = { mat: matName, price: it.unit_price, qty: 0, total: 0, isExtra: true };
    matSummary[key].qty   += it.net_cubic;
    matSummary[key].total += it.net_cubic * it.unit_price;
  });
  const summaryValues = Object.values(matSummary);
  const summaryRows = summaryValues.map((v, i) => `
    <tr style="${v.isExtra ? 'background:#fffbf5' : ''}">
      <td style="text-align:center;color:#5a7a99">${i+1}</td>
      <td>${v.isExtra ? '<em style="color:#8a6a30">➕ كمية إضافية</em>' : v.mat}</td>
      <td style="text-align:center;font-weight:700">${fmt(v.qty)} م³</td>
      <td style="text-align:center">${fmt(v.price)} جنيه/م³</td>
      ${disc > 0 ? `<td style="text-align:center;color:#dc2626">${summaryValues.length === 1 ? fmt(disc) + ' جنيه' : (i === summaryValues.length - 1 ? fmt(disc) + ' جنيه' : '—')}</td>` : ''}
      <td style="text-align:center;font-weight:700;color:${color}">${fmt(v.total)} جنيه</td>
    </tr>`).join('');
  const summaryTotalQty = [...receiptItems, ...extraItems].reduce((s, i) => s + i.net_cubic, 0);
  const summarySection = summaryValues.length > 0 ? `
    <div style="margin-bottom:14px">
      <div style="background:${color};color:#fff;padding:5px 12px;border-radius:6px;margin-bottom:6px;font-size:11px;font-weight:700">📦 ملخص الكميات والأسعار</div>
      <table>
        <thead>
          <tr>
            <th style="text-align:center;width:28px">#</th>
            <th>الخامة</th>
            <th style="text-align:center">الكمية م³</th>
            <th style="text-align:center">سعر الوحدة</th>
            ${disc > 0 ? `<th style="text-align:center;color:#dc2626">الخصم</th>` : ''}
            <th style="text-align:center">الإجمالي</th>
          </tr>
        </thead>
        <tbody>
          ${summaryRows}
          <tr class="total-row">
            <td colspan="${disc > 0 ? 3 : 2}" style="font-size:10px">الإجمالي</td>
            <td style="text-align:center;font-weight:700">${fmt(summaryTotalQty)} م³</td>
            ${disc > 0 ? `<td style="text-align:center;color:#dc2626;font-weight:700">- ${fmt(disc)} جنيه</td>` : ''}
            <td style="text-align:center;font-weight:700;color:${color}">${fmt(subtotal)} جنيه</td>
          </tr>
        </tbody>
      </table>
    </div>` : '';

  await openPrintWindow(`${inv.invoice_type==='statement'?'مستخلص':'فاتورة'} ${inv.invoice_number}`, async ()=>`
    <div class="doc-title-bar">
      <h2>${inv.invoice_type==='statement'?'📋 مستخلص مالي':'🧾 فاتورة ضريبية'} رقم: ${inv.invoice_number}</h2>
      <div class="doc-meta">التاريخ: ${inv.issue_date}<br>الحالة: ${statusL[inv.status]||inv.status}</div>
    </div>
    <div class="info-cards">
      <div class="info-card">
        <div class="info-card-label">العميل</div>
        <div class="info-card-value">${inv.clients?.name||''}</div>
        ${inv.clients?.phone?`<div style="font-size:11px;color:#777;margin-top:3px">📞 ${inv.clients.phone}</div>`:''}
        ${inv.clients?.tax_number?`<div style="font-size:11px;color:#777">الرقم الضريبي: ${inv.clients.tax_number}</div>`:''}
      </div>
      <div class="info-card">
        <div class="info-card-label">الموقع</div>
        <div class="info-card-value">${inv.sites?.name||''}</div>
        ${inv.sites?.location?`<div style="font-size:11px;color:#777;margin-top:3px">📍 ${inv.sites.location}</div>`:''}
      </div>
      ${inv.period_from?`<div class="info-card"><div class="info-card-label">فترة المستخلص</div><div class="info-card-value" style="font-size:12px">من ${inv.period_from}<br>إلى ${inv.period_to||'—'}</div></div>`:''}
      <div class="info-card">
        <div class="info-card-label">الإجمالي المستحق</div>
        <div class="info-card-value" style="color:${color};font-size:16px">${fmt(remaining>0?remaining:total)} جنيه</div>
        ${remaining>0?`<div style="color:#dc2626;font-size:11px;margin-top:2px">متبقي: ${fmt(remaining)} جنيه</div>`:`<div style="color:#16a34a;font-size:11px;margin-top:2px">✓ مسدد بالكامل</div>`}
      </div>
    </div>
    ${summarySection}
    <table>
      <thead><tr><th>#</th><th>رقم الايصال</th><th>تاريخ التحميل</th><th>الخامة</th><th>الكمية م³</th><th>سعر الوحدة</th><th>الإجمالي</th></tr></thead>
      <tbody>
        ${receiptItems.length?`<tr><td colspan="7" style="background:#e8f4fd;font-weight:700;color:#1557a0;padding:4px 6px;font-size:10px">📋 الكمية الموردة (إيصالات)</td></tr>`:''}
        ${receiptItems.map((it,i)=>`<tr>
          <td class="td-muted">${i+1}</td>
          <td><strong>${it.loading_receipts?.receipt_number||''}</strong></td>
          <td class="td-muted">${it.loading_receipts?.loading_date||''}</td>
          <td>${it.loading_receipts?.materials?.name||''}</td>
          <td><strong>${fmt(it.net_cubic)}</strong></td>
          <td>${fmt(it.unit_price)}</td>
          <td><strong>${fmt(it.net_cubic*it.unit_price)}</strong></td>
        </tr>`).join('')}
        ${receiptItems.length?`<tr class="total-row"><td colspan="4" style="text-align:left;font-size:10px">إجمالي الإيصالات</td><td>${fmt(receiptItems.reduce((s,i)=>s+i.net_cubic,0))} م³</td><td></td><td>${fmt(receiptItems.reduce((s,i)=>s+i.net_cubic*i.unit_price,0))}</td></tr>`:''}
        ${extraItems.length?`<tr><td colspan="7" style="background:#fff3e0;font-weight:700;color:#8a4a00;padding:4px 6px;font-size:10px">➕ الكمية الإضافية</td></tr>`:''}
        ${extraItems.map((it,i)=>`<tr style="background:#fffbf5">
          <td class="td-muted">${receiptItems.length+i+1}</td>
          <td colspan="2" style="color:var(--muted);font-size:10px">كمية إضافية</td>
          <td>${it._matName||it.materials?.name||'—'}</td>
          <td><strong>${fmt(it.net_cubic)}</strong></td>
          <td>${fmt(it.unit_price)}</td>
          <td><strong>${fmt(it.net_cubic*it.unit_price)}</strong></td>
        </tr>`).join('')}
        ${extraItems.length?`<tr class="total-row"><td colspan="4" style="text-align:left;font-size:10px">إجمالي الكمية الإضافية</td><td>${fmt(extraItems.reduce((s,i)=>s+i.net_cubic,0))} م³</td><td></td><td>${fmt(extraItems.reduce((s,i)=>s+i.net_cubic*i.unit_price,0))}</td></tr>`:''}
      </tbody>
    </table>
    <div style="display:flex;justify-content:flex-end">
      <div class="totals-box">
        ${receiptItems.length?`<div class="totals-row" style="font-size:11px;color:#555"><span>الكمية الموردة (${fmt(receiptItems.reduce((s,i)=>s+i.net_cubic,0))} م³)</span><span>${fmt(receiptItems.reduce((s,i)=>s+i.net_cubic*i.unit_price,0))} جنيه</span></div>`:''}
        ${extraItems.length?`<div class="totals-row" style="font-size:11px;color:#555"><span>الكمية الإضافية (${fmt(extraItems.reduce((s,i)=>s+i.net_cubic,0))} م³)</span><span>${fmt(extraItems.reduce((s,i)=>s+i.net_cubic*i.unit_price,0))} جنيه</span></div>`:''}
        <div class="totals-row" style="border-top:1px solid #ccc;margin-top:4px;padding-top:4px"><span>المجموع الفرعي</span><span>${fmt(subtotal)} جنيه</span></div>
        ${disc>0?`<div class="totals-row"><span>الخصم</span><span style="color:#dc2626">- ${fmt(disc)} جنيه</span></div>`:''}
        ${inv.tax_rate>0?`<div class="totals-row"><span>ضريبة القيمة المضافة (${inv.tax_rate}%)</span><span>${fmt(taxAmt)} جنيه</span></div>`:''}
        ${inv.paid_amount>0?`<div class="totals-row"><span>المدفوع مسبقاً</span><span style="color:#16a34a">- ${fmt(inv.paid_amount)} جنيه</span></div>`:''}
        <div class="totals-row"><span>الإجمالي المستحق</span><span>${fmt(remaining>0?remaining:total)} جنيه</span></div>
      </div>
    </div>
    ${inv.notes?`<div class="notes-box">📝 <strong>ملاحظات:</strong> ${inv.notes}</div>`:''}
    <div class="sig-row">
      <div class="sig-box"><div class="sig-line">توقيع العميل</div></div>
      <div class="sig-box"><div class="sig-line">توقيع المسؤول</div></div>
      <div class="sig-box"><div class="sig-line">الختم</div></div>
    </div>
  `);
}

async function printReport() {
  const body  = document.getElementById('report-body').innerHTML;
  const title = document.getElementById('report-title').textContent;
  if (!body) { toast('لا يوجد تقرير للطباعة',true); return; }
  await openPrintWindow(title, async ()=>`
    <div class="doc-title-bar">
      <h2>📊 ${title}</h2>
      <div class="doc-meta">${new Date().toLocaleDateString('ar-EG',{year:'numeric',month:'long',day:'numeric'})}</div>
    </div>
    ${body}
  `);
}

async function printClientAccount() {
  const cid = document.getElementById('ca-client-sel').value;
  if (!cid) { toast('اختر عميلاً أولاً',true); return; }
  const clientData = await qOne('clients',{eq:{id:parseInt(cid)}});
  const clientName = clientData?.name||'';
  const from = document.getElementById('ca-from').value;
  const to   = document.getElementById('ca-to').value;
  const openingBal = parseFloat(clientData?.opening_balance||0);
  const statsHtml = `<div class="stats-bar">
    <div class="stat-box"><div class="stat-box-label">إجمالي الكميات م³</div><div class="stat-box-value">${document.getElementById('ca-total-cubic').textContent}</div></div>
    <div class="stat-box"><div class="stat-box-label">إجمالي الفواتير</div><div class="stat-box-value">${document.getElementById('ca-total-invoiced').textContent}</div></div>
    <div class="stat-box"><div class="stat-box-label">إجمالي المدفوع</div><div class="stat-box-value">${document.getElementById('ca-total-paid').textContent}</div></div>
    <div class="stat-box"><div class="stat-box-label">الرصيد المستحق</div><div class="stat-box-value">${document.getElementById('ca-balance').textContent}</div></div>
  </div>`;
  const openingNote = openingBal!==0 ? `<div class="notes-box">📊 <strong>رصيد افتتاحي:</strong> ${fmt(Math.abs(openingBal))} جنيه ${openingBal>0?'(عليه)':'(له)'} ${clientData?.opening_date?'| من: '+clientData.opening_date:''}</div>` : '';
  await openPrintWindow(`كشف حساب عميل — ${clientName}`, async ()=>`
    <div class="doc-title-bar">
      <h2>📒 كشف حساب عميل</h2>
      <div class="doc-meta">${clientName}<br>${from?'من: '+from+' ':''} ${to?'إلى: '+to:''}</div>
    </div>
    <div class="info-cards">
      <div class="info-card"><div class="info-card-label">العميل</div><div class="info-card-value">${clientName}</div>${clientData?.phone?`<div style="font-size:11px;color:#777;margin-top:3px">📞 ${clientData.phone}</div>`:''}</div>
      <div class="info-card"><div class="info-card-label">الفترة</div><div class="info-card-value" style="font-size:12px">${from||'من البداية'}<br>${to||'حتى الآن'}</div></div>
    </div>
    ${openingNote}
    ${statsHtml}
    ${document.getElementById('ca-content').innerHTML}
  `);
}

async function printSupplierAccount() {
  const sid = document.getElementById('sa-supplier-sel').value;
  if (!sid) { toast('اختر مورداً أولاً',true); return; }
  const supplierData = await qOne('suppliers',{eq:{id:parseInt(sid)}});
  const supplierName = supplierData?.name||'';
  const from = document.getElementById('sa-from').value;
  const to   = document.getElementById('sa-to').value;
  const openingBal = parseFloat(supplierData?.opening_balance||0);
  const statsHtml = `<div class="stats-bar">
    <div class="stat-box"><div class="stat-box-label">إجمالي الرحلات</div><div class="stat-box-value">${document.getElementById('sa-trips').textContent}</div></div>
    <div class="stat-box"><div class="stat-box-label">إجمالي الكميات م³</div><div class="stat-box-value">${document.getElementById('sa-cubic').textContent}</div></div>
    <div class="stat-box"><div class="stat-box-label">مستحقات النولون</div><div class="stat-box-value">${document.getElementById('sa-transport-total').textContent}</div></div>
    <div class="stat-box"><div class="stat-box-label">عدد السيارات</div><div class="stat-box-value">${document.getElementById('sa-trucks-count').textContent}</div></div>
  </div>`;
  const openingNote = openingBal!==0 ? `<div class="notes-box">📊 <strong>رصيد افتتاحي:</strong> ${fmt(Math.abs(openingBal))} جنيه ${openingBal>0?'(مستحق له)':'(عليه)'} ${supplierData?.opening_date?'| من: '+supplierData.opening_date:''}</div>` : '';
  await openPrintWindow(`كشف حساب مورد — ${supplierName}`, async ()=>`
    <div class="doc-title-bar">
      <h2>🚛 كشف حساب مورد</h2>
      <div class="doc-meta">${supplierName}<br>${from?'من: '+from+' ':''} ${to?'إلى: '+to:''}</div>
    </div>
    <div class="info-cards">
      <div class="info-card"><div class="info-card-label">المورد</div><div class="info-card-value">${supplierName}</div>${supplierData?.phone?`<div style="font-size:11px;color:#777;margin-top:3px">📞 ${supplierData.phone}</div>`:''} ${supplierData?.bank_name?`<div style="font-size:11px;color:#777">🏦 ${supplierData.bank_name} — ${supplierData.bank_account||''}</div>`:''}</div>
      <div class="info-card"><div class="info-card-label">الفترة</div><div class="info-card-value" style="font-size:12px">${from||'من البداية'}<br>${to||'حتى الآن'}</div></div>
    </div>
    ${openingNote}
    ${statsHtml}
    ${document.getElementById('sa-content').innerHTML}
  `);
}

async function printCurrentPage() {
  const activePage = document.querySelector('.page.active'); if (!activePage) return;
  const pageId = activePage.id.replace('page-','');
  if (pageId==='client-account')   { printClientAccount(); return; }
  if (pageId==='supplier-account') { printSupplierAccount(); return; }
  const tables = activePage.querySelectorAll('table');
  if (!tables.length) { toast('لا يوجد جدول للطباعة',true); return; }
  let tablesHtml=''; tables.forEach(t=>{tablesHtml+=t.outerHTML;});
  const title = document.getElementById('page-title').textContent;
  await openPrintWindow(title, async ()=>`
    <div class="doc-title-bar">
      <h2>📋 ${title}</h2>
      <div class="doc-meta">${new Date().toLocaleDateString('ar-EG',{year:'numeric',month:'long',day:'numeric'})}</div>
    </div>
    ${tablesHtml}
  `);
}

async function populateReportDropdowns() {
  populateSelect('rpt-client',_cache.clients,'id',r=>r.name);
  populateSelect('rpt-client2',_cache.clients,'id',r=>r.name);
}
async function loadRptSites() {
  const cid=document.getElementById('rpt-client').value; if (!cid) return;
  const sites=await q('sites',{eq:{client_id:parseInt(cid),is_active:true},order:'name'});
  populateSelect('rpt-site',sites,'id',r=>r.name);
}
async function loadRptSites2() {
  const cid=document.getElementById('rpt-client2').value; if (!cid) return;
  const sites=await q('sites',{eq:{client_id:parseInt(cid),is_active:true},order:'name'});
  populateSelect('rpt-site2',sites,'id',r=>r.name);
}

async function generateClientDailyReport() {
  const cid=document.getElementById('rpt-client').value, date=document.getElementById('rpt-entry-date').value;
  if (!cid||!date){toast('اختر العميل والتاريخ',true);return;}
  const client=await qOne('clients',{eq:{id:parseInt(cid)}});
  const {data:rows}=await sb.from('loading_receipts').select('receipt_number,loading_date,supply_type,water_bond_number,aging_location,gross_cubic,deduction,transport_price,material_price,sites(name),materials(name)').eq('client_id',parseInt(cid)).eq('entry_date',date).eq('is_active',true).order('loading_date');
  if (!rows?.length){toast('لا توجد إيصالات في هذا التاريخ',true);return;}
  const totalNet=rows.reduce((s,r)=>s+(r.gross_cubic-r.deduction),0);
  const totalAmt=rows.reduce((s,r)=>s+(r.gross_cubic-r.deduction)*(r.transport_price+r.material_price),0);
  document.getElementById('report-title-daily').textContent=`كشف يومي - ${client?.name} - ${date}`;
  document.getElementById('report-body-daily').innerHTML=`<table style="width:100%;font-size:13px"><thead><tr>${['رقم الايصال','تاريخ التحميل','الموقع','الخامة','مكان التعتيق','قبل الخصم','الخصم','الصافي م³','السعر','الإجمالي'].map(h=>`<th style="padding:8px;background:var(--sand);text-align:right">${h}</th>`).join('')}</tr></thead><tbody>
  ${rows.map(r=>{const net=r.gross_cubic-r.deduction,up=r.transport_price+r.material_price;return`<tr style="border-bottom:1px solid var(--sand-d)"><td style="padding:8px">${r.receipt_number}</td><td style="padding:8px">${r.loading_date}</td><td style="padding:8px">${r.sites?.name||''}</td><td style="padding:8px">${r.materials?.name||''}</td><td style="padding:8px">${r.aging_location||'—'}</td><td style="padding:8px">${fmt(r.gross_cubic)}</td><td style="padding:8px;color:var(--danger)">${r.deduction>0?fmt(r.deduction):'—'}</td><td style="padding:8px;font-weight:700">${fmt(net)}</td><td style="padding:8px">${fmt(up)}</td><td style="padding:8px;font-weight:700;color:var(--rust)">${fmt(net*up)}</td></tr>`;}).join('')}
  <tr style="background:var(--sand);font-weight:700"><td colspan="7" style="padding:10px">الإجمالي</td><td style="padding:10px">${fmt(totalNet)} م³</td><td></td><td style="padding:10px;color:var(--rust)">${fmt(totalAmt)}</td></tr>
  </tbody></table>`;
  document.getElementById('report-output-daily').style.display='block';
}

async function generateSiteReport() {
  const cid=document.getElementById('rpt-client2').value, sid=document.getElementById('rpt-site2').value;
  const from=document.getElementById('rpt-from').value, to=document.getElementById('rpt-to').value;
  if (!cid||!sid){toast('اختر العميل والموقع',true);return;}
  const [client,site]=await Promise.all([qOne('clients',{eq:{id:parseInt(cid)}}),qOne('sites',{eq:{id:parseInt(sid)}})]);
  let req=sb.from('loading_receipts').select('receipt_number,loading_date,supply_type,gross_cubic,deduction,transport_price,material_price,materials(name)').eq('client_id',parseInt(cid)).eq('site_id',parseInt(sid)).eq('is_active',true).order('loading_date');
  if (from) req=req.gte('loading_date',from);
  if (to) req=req.lte('loading_date',to);
  const {data:rows}=await req;
  if (!rows?.length){toast('لا توجد إيصالات',true);return;}
  const totalNet=rows.reduce((s,r)=>s+(r.gross_cubic-r.deduction),0);
  const totalAmt=rows.reduce((s,r)=>s+(r.gross_cubic-r.deduction)*(r.transport_price+r.material_price),0);
  document.getElementById('report-title-site').textContent=`كشف موقع: ${site?.name} - ${client?.name}`;
  document.getElementById('report-body-site').innerHTML=`<p style="color:var(--muted);font-size:13px;margin-bottom:12px">الفترة: ${from||'—'} إلى ${to||'—'} | عدد الرحلات: ${rows.length}</p>
  <table style="width:100%;font-size:13px"><thead><tr>${['رقم الايصال','التاريخ','الخامة','النوع','قبل الخصم','الخصم','الصافي م³','السعر','الإجمالي'].map(h=>`<th style="padding:8px;background:var(--sand);text-align:right">${h}</th>`).join('')}</tr></thead><tbody>
  ${rows.map(r=>{const net=r.gross_cubic-r.deduction,up=r.transport_price+r.material_price;return`<tr style="border-bottom:1px solid var(--sand-d)"><td style="padding:8px">${r.receipt_number}</td><td style="padding:8px">${r.loading_date}</td><td style="padding:8px">${r.materials?.name||''}</td><td style="padding:8px"><span class="badge ${supplyBadge(r.supply_type)}">${supplyLabel(r.supply_type)}</span></td><td style="padding:8px">${fmt(r.gross_cubic)}</td><td style="padding:8px;color:var(--danger)">${r.deduction>0?fmt(r.deduction):'—'}</td><td style="padding:8px;font-weight:700">${fmt(net)}</td><td style="padding:8px">${fmt(up)}</td><td style="padding:8px;font-weight:700;color:var(--rust)">${fmt(net*up)}</td></tr>`;}).join('')}
  <tr style="background:var(--sand);font-weight:700"><td colspan="6" style="padding:10px">الإجمالي</td><td style="padding:10px">${fmt(totalNet)} م³</td><td></td><td style="padding:10px;color:var(--rust)">${fmt(totalAmt)}</td></tr>
  </tbody></table>`;
  document.getElementById('report-output-site').style.display='block';
}

// printReport moved to unified print system above

// ═══════════════════════════════════════════════
//  REPORTS PAGE — Tab switching
// ═══════════════════════════════════════════════
function rTab(name, btn) {
  ['pl','daily','site'].forEach(t => {
    const c = document.getElementById('rtab-content-'+t);
    const b = document.getElementById('rtab-'+t);
    if (c) c.style.display = t===name ? '' : 'none';
    if (b) { b.classList.toggle('btn-primary', t===name); b.classList.toggle('btn-secondary', t!==name); }
  });
}

// ═══════════════════════════════════════════════
//  P&L — Period helpers
// ═══════════════════════════════════════════════
function plSetPeriod(p) {
  const now = new Date();
  let from='', to='';
  if (p==='month') {
    from = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-01`;
    to   = today();
  } else if (p==='quarter') {
    const q = Math.floor(now.getMonth()/3);
    from = `${now.getFullYear()}-${String(q*3+1).padStart(2,'0')}-01`;
    to   = today();
  } else if (p==='year') {
    from = `${now.getFullYear()}-01-01`;
    to   = today();
  }
  // 'all' => leave empty
  document.getElementById('pl-from').value = from;
  document.getElementById('pl-to').value   = to;
}

// ═══════════════════════════════════════════════
//  P&L — Main generator
// ═══════════════════════════════════════════════
async function generatePL() {
  const from = document.getElementById('pl-from').value;
  const to   = document.getElementById('pl-to').value;
  const out  = document.getElementById('pl-output');
  const printBtn = document.getElementById('pl-print-btn');
  out.innerHTML = '<div style="text-align:center;padding:32px;color:var(--muted)">⏳ جاري حساب التقرير...</div>';
  out.style.display = 'block';
  printBtn.style.display = 'none';

  try {
    // ── 1. Fetch all needed data in parallel ──
    let recQ = sb.from('loading_receipts')
      .select('id,loading_date,supply_type,gross_cubic,deduction,deduction_price,transport_price,material_price,site_id,clients(id,name),sites(name),materials(id,name)')
      .eq('is_active',true);
    if (from) recQ = recQ.gte('loading_date',from);
    if (to)   recQ = recQ.lte('loading_date',to);

    let expQ = sb.from('expenses')
      .select('expense_date,category,description,amount')
      .eq('is_active',true);
    if (from) expQ = expQ.gte('expense_date',from);
    if (to)   expQ = expQ.lte('expense_date',to);

    let supPayQ = sb.from('supplier_payments')
      .select('payment_date,payment_type,amount,suppliers(name)')
      .eq('is_active',true);
    if (from) supPayQ = supPayQ.gte('payment_date',from);
    if (to)   supPayQ = supPayQ.lte('payment_date',to);

    const [
      { data: recs },
      { data: exps },
      { data: supPays },
      { data: sitePrices },
    ] = await Promise.all([
      recQ,
      expQ,
      supPayQ,
      sb.from('site_material_prices')
        .select('site_id,material_id,supply_type,effective_date,selling_transport_price,selling_material_price,transport_price,material_price')
        .order('effective_date',{ascending:false}),
    ]);

    const rows    = recs    || [];
    const expRows = exps    || [];
    const supRows = supPays || [];
    const priceMap = sitePrices || [];

    // ── 2. Price lookup (سعر البيع) ──
    function getSellPrice(r) {
      const match = priceMap.find(p =>
        String(p.site_id)===String(r.site_id) &&
        String(p.material_id)===String(r.materials?.id||0) &&
        p.supply_type===r.supply_type &&
        (p.effective_date||'9999') <= (r.loading_date||'9999')
      );
      if (match) return { sT: parseFloat(match.selling_transport_price)||0, sM: parseFloat(match.selling_material_price)||0 };
      return { sT: 0, sM: 0 };
    }

    // ── 3. Calc per receipt ──
    let totalRevenue = 0, totalCostPurchase = 0;
    let revenueTransport = 0, revenueMaterial = 0;
    let costTransport = 0, costMaterial = 0;
    let totalNet = 0, totalTrips = rows.length;
    let revenueByClient = {}, costBySupplyType = { transport_only:0, full_supply:0, material_only:0, stone_transport:0 };

    rows.forEach(r => {
      const net = (r.gross_cubic||0) - (r.deduction||0);
      const dedAmt = (r.deduction||0) * (r.deduction_price||0);
      totalNet += net;

      // تكلفة الشراء
      const cT = parseFloat(r.transport_price||0);
      const cM = parseFloat(r.material_price||0);
      const cost = (net * (cT + cM)) - dedAmt;
      costTransport += net * cT;
      costMaterial  += net * cM;
      totalCostPurchase += cost;

      // إيراد البيع
      const { sT, sM } = getSellPrice(r);
      const rev = net * (sT + sM);
      revenueTransport += net * sT;
      revenueMaterial  += net * sM;
      totalRevenue += rev;

      // تفصيل حسب العميل
      const cName = r.clients?.name || 'غير محدد';
      if (!revenueByClient[cName]) revenueByClient[cName] = { revenue:0, cost:0, cubic:0, trips:0 };
      revenueByClient[cName].revenue += rev;
      revenueByClient[cName].cost    += cost;
      revenueByClient[cName].cubic   += net;
      revenueByClient[cName].trips   ++;

      costBySupplyType[r.supply_type] = (costBySupplyType[r.supply_type]||0) + cost;
    });

    const hasSellPrices = priceMap.some(p=>(p.selling_transport_price||0)>0||(p.selling_material_price||0)>0);

    // ── 4. Expenses ──
    const totalExpenses = expRows.reduce((s,e)=>s+parseFloat(e.amount||0),0);
    const expByCategory = {};
    expRows.forEach(e => {
      expByCategory[e.category] = (expByCategory[e.category]||0) + parseFloat(e.amount||0);
    });

    // ── 5. Supplier payments (actual cash out) ──
    const totalSupPaid   = supRows.reduce((s,p)=>s+parseFloat(p.amount||0),0);
    const supPayByCash   = supRows.filter(p=>p.payment_type==='cash').reduce((s,p)=>s+parseFloat(p.amount||0),0);
    const supPayByCust   = supRows.filter(p=>p.payment_type==='custody').reduce((s,p)=>s+parseFloat(p.amount||0),0);
    const supPayByTrans  = supRows.filter(p=>p.payment_type==='bank_transfer').reduce((s,p)=>s+parseFloat(p.amount||0),0);

    // ── 6. P&L summary ──
    const grossProfit  = totalRevenue - totalCostPurchase;
    const grossMargin  = totalRevenue > 0 ? (grossProfit/totalRevenue*100) : 0;
    const operatingProfit = grossProfit - totalExpenses;
    const operatingMargin = totalRevenue > 0 ? (operatingProfit/totalRevenue*100) : 0;

    // costBase: when no sell prices, use cost as proxy
    const revenueDisplay = hasSellPrices ? totalRevenue : totalCostPurchase;
    const label = (n, color='var(--ink)') =>
      `<span style="color:${color};font-weight:700">${n>=0?'':'-'}${fmt(Math.abs(n))}</span>`;
    const pct = n => `<span style="font-size:11px;color:var(--muted)">(${n.toFixed(1)}%)</span>`;
    const row = (name, val, color, indent=0, sub=false) =>
      `<tr style="border-bottom:1px solid var(--sand-d)${sub?';background:var(--sand)':''}">
        <td style="padding:${sub?'6':'10'}px 14px;padding-right:${14+indent*18}px;font-size:${sub?'12':'13'}px;color:${sub?'var(--muted)':'var(--ink)'}">${name}</td>
        <td style="padding:${sub?'6':'10'}px 14px;text-align:left;font-size:${sub?'12':'13'}px">${label(val,color)}</td>
        <td style="padding:${sub?'6':'10'}px 14px;text-align:left;font-size:11px;color:var(--muted)">${totalRevenue>0?pct(Math.abs(val)/totalRevenue*100*(val<0?-1:1)):''}</td>
      </tr>`;
    const hRow = (name, val, color) =>
      `<tr style="background:${color};border-bottom:2px solid rgba(0,0,0,0.08)">
        <td style="padding:12px 14px;font-size:14px;font-weight:800;color:#fff">${name}</td>
        <td style="padding:12px 14px;text-align:left;font-size:15px;font-weight:800;color:#fff">${val>=0?'':'- '}${fmt(Math.abs(val))}</td>
        <td style="padding:12px 14px;text-align:left;font-size:12px;color:rgba(255,255,255,0.75)">${totalRevenue>0?'('+((Math.abs(val)/totalRevenue)*100).toFixed(1)+'%)':''}</td>
      </tr>`;
    const sepRow = (title) =>
      `<tr><td colspan="3" style="padding:10px 14px;font-size:11px;font-weight:700;letter-spacing:.5px;background:var(--sand-d);color:var(--stone-d);text-transform:uppercase">${title}</td></tr>`;

    const periodLabel = (!from&&!to) ? 'كل الفترات' : `${from||'البداية'} — ${to||'الآن'}`;

    // ── Client breakdown ──
    const clientRows = Object.entries(revenueByClient)
      .sort((a,b)=>b[1].revenue-a[1].revenue)
      .map(([name,d])=>{
        const gp = d.revenue - d.cost;
        const gpPct = d.revenue>0 ? (gp/d.revenue*100).toFixed(1) : '—';
        return `<tr style="border-bottom:1px solid var(--sand-d)">
          <td style="padding:8px 14px;font-weight:600">${name}</td>
          <td style="padding:8px;text-align:center;color:var(--muted);font-size:12px">${d.trips}</td>
          <td style="padding:8px;text-align:center;color:var(--teal);font-weight:600">${fmt(d.cubic)} م³</td>
          <td style="padding:8px;text-align:left;color:var(--success);font-weight:700">${fmt(d.revenue)}</td>
          <td style="padding:8px;text-align:left;color:var(--rust)">${fmt(d.cost)}</td>
          <td style="padding:8px;text-align:left;font-weight:700;color:${gp>=0?'var(--success)':'var(--danger)'}">${fmt(gp)}</td>
          <td style="padding:8px;text-align:center;font-size:12px;color:${parseFloat(gpPct)>=0?'var(--teal)':'var(--danger)'}">${gpPct}%</td>
        </tr>`;
      }).join('');

    // ── Expense breakdown ──
    const expCatRows = Object.entries(expByCategory)
      .sort((a,b)=>b[1]-a[1])
      .map(([cat,amt])=>`<tr style="border-bottom:1px solid var(--sand-d)">
        <td style="padding:7px 14px;padding-right:30px;font-size:12px;color:var(--muted)">${cat}</td>
        <td style="padding:7px 14px;text-align:left;font-size:12px;color:var(--rust)">${fmt(amt)}</td>
        <td style="padding:7px 14px;text-align:left;font-size:11px;color:var(--muted)">${totalExpenses>0?'('+((amt/totalExpenses)*100).toFixed(1)+'%)':''}</td>
      </tr>`).join('');

    const noSellWarning = !hasSellPrices ? `
      <div style="background:#FFF7ED;border:1px solid #FED7AA;border-radius:10px;padding:12px 16px;margin-bottom:16px;font-size:13px;color:#9A3412;display:flex;align-items:center;gap:10px">
        <span style="font-size:20px">⚠️</span>
        <span>لم يتم تسجيل أسعار البيع في المواقع — لا يمكن حساب الإيرادات بدقة. يظهر التقرير تكلفة الشراء فقط.</span>
      </div>` : '';

    out.innerHTML = `
    ${noSellWarning}

    <!-- KPI Strip -->
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:20px">
      <div style="background:linear-gradient(135deg,#166534,#16a34a);border-radius:12px;padding:16px;color:#fff;text-align:center">
        <div style="font-size:11px;opacity:.8;margin-bottom:4px">إجمالي الإيرادات</div>
        <div style="font-size:18px;font-weight:800">${fmt(totalRevenue)} ج</div>
      </div>
      <div style="background:linear-gradient(135deg,#7c3aed,#6d28d9);border-radius:12px;padding:16px;color:#fff;text-align:center">
        <div style="font-size:11px;opacity:.8;margin-bottom:4px">إجمالي التكاليف</div>
        <div style="font-size:18px;font-weight:800">${fmt(totalCostPurchase+totalExpenses)} ج</div>
      </div>
      <div style="background:linear-gradient(135deg,${operatingProfit>=0?'#0f766e,#0d9488':'#991b1b,#dc2626'});border-radius:12px;padding:16px;color:#fff;text-align:center">
        <div style="font-size:11px;opacity:.8;margin-bottom:4px">صافي الربح / الخسارة</div>
        <div style="font-size:18px;font-weight:800">${fmt(operatingProfit)} ج</div>
      </div>
      <div style="background:linear-gradient(135deg,#0369a1,#0284c7);border-radius:12px;padding:16px;color:#fff;text-align:center">
        <div style="font-size:11px;opacity:.8;margin-bottom:4px">هامش الربح التشغيلي</div>
        <div style="font-size:18px;font-weight:800">${operatingMargin.toFixed(1)}%</div>
      </div>
      <div style="background:linear-gradient(135deg,#92400e,#b45309);border-radius:12px;padding:16px;color:#fff;text-align:center">
        <div style="font-size:11px;opacity:.8;margin-bottom:4px">إجمالي الكميات</div>
        <div style="font-size:18px;font-weight:800">${fmt(totalNet)} م³</div>
      </div>
      <div style="background:linear-gradient(135deg,#1e3a5f,#1d4ed8);border-radius:12px;padding:16px;color:#fff;text-align:center">
        <div style="font-size:11px;opacity:.8;margin-bottom:4px">عدد الإيصالات</div>
        <div style="font-size:18px;font-weight:800">${totalTrips}</div>
      </div>
    </div>

    <!-- P&L Statement -->
    <div id="pl-printable">
    <div style="background:linear-gradient(135deg,#1A2C52,#1E3A6E);border-radius:12px 12px 0 0;padding:18px 24px;color:#fff;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
      <div>
        <div style="font-size:16px;font-weight:800">قائمة الأرباح والخسائر</div>
        <div style="font-size:11px;opacity:.65;margin-top:2px">الفترة: ${periodLabel}</div>
      </div>
      <div style="font-size:12px;opacity:.6">${new Date().toLocaleDateString('ar-EG')}</div>
    </div>
    <div style="overflow-x:auto;border:1px solid var(--sand-d);border-top:none;border-radius:0 0 12px 12px">
    <table style="width:100%;border-collapse:collapse;font-size:13px">
      <thead>
        <tr style="background:var(--sand-d)">
          <th style="padding:10px 14px;text-align:right;font-weight:700;width:55%">البند</th>
          <th style="padding:10px 14px;text-align:left;font-weight:700;width:25%">المبلغ (ج)</th>
          <th style="padding:10px 14px;text-align:left;font-weight:700;width:20%">% من الإيراد</th>
        </tr>
      </thead>
      <tbody>
        ${sepRow('أولاً: الإيرادات')}
        ${hasSellPrices ? row('إيراد النولون (نقل)', revenueTransport, 'var(--success)', 1, true) : ''}
        ${hasSellPrices ? row('إيراد الخامات (مواد)', revenueMaterial, 'var(--success)', 1, true) : ''}
        ${hRow('إجمالي الإيرادات', totalRevenue, '#166534')}

        ${sepRow('ثانياً: تكلفة الشراء (COGS)')}
        ${row('تكلفة النولون المدفوعة للموردين', costTransport, 'var(--rust)', 1, true)}
        ${row('تكلفة الخامات', costMaterial, 'var(--rust)', 1, true)}
        ${hRow('إجمالي تكلفة الشراء', -totalCostPurchase, '#7c2d12')}

        ${hRow('مجمل الربح (Gross Profit)', grossProfit, grossProfit>=0?'#0f766e':'#991b1b')}

        ${sepRow('ثالثاً: المصروفات التشغيلية')}
        ${expCatRows || `<tr><td colspan="3" style="padding:8px 14px;color:var(--muted);font-size:12px">لا توجد مصروفات في هذه الفترة</td></tr>`}
        ${row('إجمالي المصروفات', -totalExpenses, 'var(--rust)')}

        ${hRow('صافي الربح / الخسارة التشغيلية', operatingProfit, operatingProfit>=0?'#166534':'#991b1b')}

        ${sepRow('معلومة: المبالغ المدفوعة للموردين (نقداً)')}
        ${row('دفعات نقدية', supPayByCash, 'var(--muted)', 1, true)}
        ${row('عهدة', supPayByCust, 'var(--muted)', 1, true)}
        ${row('تحويل بنكي', supPayByTrans, 'var(--muted)', 1, true)}
        ${row('إجمالي ما صُرف للموردين', supRowstotalSupPaid_PLACEHOLDER, 'var(--stone-d)')}
      </tbody>
    </table>
    </div>
    </div>

    <!-- Breakdown by Client -->
    <div style="margin-top:20px">
      <div style="background:linear-gradient(135deg,#0c4a6e,#0369a1);border-radius:12px 12px 0 0;padding:14px 18px;color:#fff;font-size:14px;font-weight:700">
        📊 تفصيل الربح حسب العميل
      </div>
      <div style="overflow-x:auto;border:1px solid var(--sand-d);border-top:none;border-radius:0 0 12px 12px">
      <table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead>
          <tr style="background:var(--sand-d)">
            <th style="padding:9px 14px;text-align:right">العميل</th>
            <th style="padding:9px;text-align:center">رحلات</th>
            <th style="padding:9px;text-align:center">الكمية م³</th>
            <th style="padding:9px;text-align:left">الإيراد</th>
            <th style="padding:9px;text-align:left">التكلفة</th>
            <th style="padding:9px;text-align:left">الربح</th>
            <th style="padding:9px;text-align:center">الهامش %</th>
          </tr>
        </thead>
        <tbody>${clientRows || '<tr><td colspan="7" style="padding:16px;text-align:center;color:var(--muted)">لا توجد بيانات</td></tr>'}</tbody>
      </table>
      </div>
    </div>
    `;

    // Fix placeholder
    out.innerHTML = out.innerHTML.replace('supRowstotalSupPaid_PLACEHOLDER', totalSupPaid);

    printBtn.style.display = '';
  } catch(err) {
    console.error(err);
    out.innerHTML = `<div style="text-align:center;padding:32px;color:var(--danger)">❌ خطأ: ${err.message}</div>`;
  }
}

function printPLReport() {
  const content = document.getElementById('pl-printable')?.innerHTML;
  if (!content) return;
  const win = window.open('','_blank');
  win.document.write(`<!DOCTYPE html><html dir="rtl"><head><meta charset="UTF-8"><title>قائمة الأرباح والخسائر</title>
  <style>body{font-family:Arial,sans-serif;direction:rtl;margin:24px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #ddd;padding:8px;font-size:12px}th{background:#eee}@media print{.no-print{display:none}}</style>
  </head><body>${content}</body></html>`);
  win.document.close();
  setTimeout(()=>win.print(),400);
}


let caCurrentTab='receipts';
async function populateClientAccountDropdowns() { populateSelect('ca-client-sel',_cache.clients,'id',r=>r.name); }

// لما يتغير العميل — ابني قائمة المواقع من جديد وبعدين اجلب البيانات
async function loadClientAccount() {
  const cid=document.getElementById('ca-client-sel').value; if (!cid) return;
  const sites=await q('sites',{eq:{client_id:parseInt(cid),is_active:true},order:'name'});
  const siteSel=document.getElementById('ca-site-sel');
  const prevSid=siteSel.value; // احفظ الاختيار القديم
  siteSel.innerHTML='<option value="">كل المواقع</option>';
  sites.forEach(s=>{const o=document.createElement('option');o.value=s.id;o.textContent=s.name;siteSel.appendChild(o);});
  // استرجع الاختيار القديم لو لسه موجود في القائمة الجديدة
  if (prevSid && [...siteSel.options].some(o=>o.value===prevSid)) siteSel.value=prevSid;
  await caRefresh();
}

// لما يتغير الموقع أو التاريخ — اجلب البيانات بس بدون ما تعيد بناء قائمة المواقع
async function caRefresh() {
  const cid=document.getElementById('ca-client-sel').value; if (!cid) return;
  const siteSel=document.getElementById('ca-site-sel');
  const sid=siteSel.value;
  const from=document.getElementById('ca-from').value, to=document.getElementById('ca-to').value;

  // جيب بيانات العميل مع الرصيد الافتتاحي
  const client=await qOne('clients',{eq:{id:parseInt(cid)}});
  const openingBal=parseFloat(client?.opening_balance||0);
  const openingDate=client?.opening_date||null;

  let rReq=sb.from('loading_receipts').select('gross_cubic,deduction,transport_price,material_price').eq('is_active',true).eq('client_id',parseInt(cid));
  if (sid) rReq=rReq.eq('site_id',parseInt(sid));
  if (from) rReq=rReq.gte('loading_date',from);
  if (to) rReq=rReq.lte('loading_date',to);
  const {data:rRows}=await rReq;
  const cubic=(rRows||[]).reduce((s,r)=>s+(r.gross_cubic-r.deduction),0);
  const rev=(rRows||[]).reduce((s,r)=>s+(r.gross_cubic-r.deduction)*(r.transport_price+r.material_price),0);

  let iReq=sb.from('invoices').select('id,subtotal,tax_rate,discount').eq('is_active',true).eq('client_id',parseInt(cid)).neq('status','cancelled');
  if (sid) iReq=iReq.eq('site_id',parseInt(sid));
  if (from) iReq=iReq.gte('issue_date',from);
  if (to)   iReq=iReq.lte('issue_date',to);
  const {data:iRows}=await iReq;
  const invoiced=(iRows||[]).reduce((s,r)=>s+(r.subtotal-r.discount)*(1-r.tax_rate/100),0);

  // المدفوعات من جدول payments مفلترة بالفترة
  const invIds=(iRows||[]).map(r=>r.id);
  let paidAmt=0;
  if (invIds.length>0) {
    let pReq=sb.from('payments').select('amount,payment_date,invoice_id').in('invoice_id',invIds);
    if (from) pReq=pReq.gte('payment_date',from);
    if (to)   pReq=pReq.lte('payment_date',to);
    const {data:pRows}=await pReq;
    paidAmt=(pRows||[]).reduce((s,r)=>s+parseFloat(r.amount||0),0);
  }

  // استلامات نقدية مباشرة من العميل
  let cashReq=sb.from('client_cash_receipts').select('amount').eq('client_id',parseInt(cid)).eq('is_active',true);
  if (from) cashReq=cashReq.gte('payment_date',from);
  if (to)   cashReq=cashReq.lte('payment_date',to);
  const {data:cashRows}=await cashReq;
  const directCash=(cashRows||[]).reduce((s,r)=>s+parseFloat(r.amount||0),0);

  // الرصيد الكلي = رصيد افتتاحي + فواتير - مدفوعات - استلامات نقدية
  const totalBalance = openingBal + invoiced - paidAmt - directCash;

  document.getElementById('ca-total-cubic').textContent=fmt(cubic);
  document.getElementById('ca-total-invoiced').textContent=fmt(invoiced);
  document.getElementById('ca-total-paid').textContent=fmt(paidAmt);
  document.getElementById('ca-balance').textContent=fmt(totalBalance);

  // عرض الرصيد الافتتاحي لو موجود
  let openingInfo='';
  if (openingBal!==0) {
    openingInfo=`<div style="background:var(--sand);border:1px solid var(--sand-dd);border-radius:8px;padding:10px 14px;margin-bottom:12px;font-size:13px">
      📊 <strong>رصيد افتتاحي:</strong> ${fmt(Math.abs(openingBal))} جنيه
      <span style="color:${openingBal>0?'var(--danger)':'var(--success)'}">${openingBal>0?'(عليه)':'(له)'}</span>
      ${openingDate?`<span class="td-muted"> | من تاريخ: ${openingDate}</span>`:''}
    </div>`;
  }
  document.getElementById('ca-opening-info')
    ? document.getElementById('ca-opening-info').innerHTML=openingInfo
    : null;

  caCurrentTab=caCurrentTab||'receipts';
  caTab(caCurrentTab,document.getElementById('ca-tab-'+caCurrentTab));
}

async function caTab(tab,btn) {
  caCurrentTab=tab;
  document.querySelectorAll('#page-client-account .btn').forEach(b=>{b.className=b.className.replace('btn-primary','btn-secondary');});
  if (btn) btn.className=btn.className.replace('btn-secondary','btn-primary');
  const cid=document.getElementById('ca-client-sel').value; if (!cid) return;
  const sid=document.getElementById('ca-site-sel').value;
  const from=document.getElementById('ca-from').value, to=document.getElementById('ca-to').value;
  const wrap=document.getElementById('ca-content');

  if (tab==='receipts') {
    let req=sb.from('loading_receipts').select('receipt_number,loading_date,entry_date,supply_type,aging_location,gross_cubic,deduction,deduction_price,transport_price,material_price,is_billed,site_id,sites(name),materials(id,name)').eq('client_id',parseInt(cid)).eq('is_active',true).order('loading_date',{ascending:false});
    if (sid) req=req.eq('site_id',parseInt(sid));
    if (from) req=req.gte('loading_date',from);
    if (to) req=req.lte('loading_date',to);
    const [{data:rows},{data:priceRows}]=await Promise.all([
      req,
      sb.from('site_material_prices')
        .select('material_id,supply_type,effective_date,selling_transport_price,selling_material_price,transport_price,material_price,site_id')
        .eq('site_id', sid||0)
        .order('effective_date',{ascending:false})
    ]);
    // جلب أسعار البيع لكل الأسعار بدون فلتر site_id لو sid مش محدد
    let allPriceRows = priceRows||[];
    if (!sid) {
      const {data:allPR}=await sb.from('site_material_prices')
        .select('material_id,supply_type,effective_date,selling_transport_price,selling_material_price,transport_price,material_price,site_id')
        .order('effective_date',{ascending:false});
      allPriceRows = allPR||[];
    }
    function getSellP(matId,supplyType,siteId,loadDate){
      const recs=(allPriceRows).filter(p=>String(p.material_id)===String(matId)&&p.supply_type===supplyType&&String(p.site_id)===String(siteId)&&(p.effective_date||'9999-99-99')<=(loadDate||'9999-99-99'));
      if(!recs.length)return null;
      recs.sort((a,b)=>(b.effective_date||'').localeCompare(a.effective_date||''));
      const r=recs[0];
      // لو السجل موجود بس أسعار البيع صفر — استخدم أسعار الشراء من السجل نفسه كسعر بيع افتراضي
      const sellT=parseFloat(r.selling_transport_price)||0;
      const sellM=parseFloat(r.selling_material_price)||0;
      if(sellT===0&&sellM===0){
        // مفيش سعر بيع محدد — ارجع null عشان يستخدم سعر الإيصال بدون تنبيه
        return null;
      }
      return{sellT,sellM};
    }
    const totCubic=(rows||[]).reduce((s,r)=>s+(r.gross_cubic-r.deduction),0);
    const totAmt=(rows||[]).reduce((s,r)=>{
      const net=r.gross_cubic-r.deduction, dedAmt=(r.deduction||0)*(r.deduction_price||0);
      const sp=getSellP(r.materials?.id,r.supply_type,r.site_id,r.loading_date);
      const sellT=sp?.sellT||r.transport_price||0, sellM=sp?.sellM||r.material_price||0;
      return s+net*(sellT+sellM)-dedAmt;
    },0);
    const totCost=(rows||[]).reduce((s,r)=>{
      const net=r.gross_cubic-r.deduction, dedAmt=(r.deduction||0)*(r.deduction_price||0);
      return s+net*(r.transport_price+r.material_price)-dedAmt;
    },0);
    wrap.innerHTML=`<div class="card"><div class="card-header"><span class="card-title">إيصالات التعتيق (${(rows||[]).length})</span>
      <div style="display:flex;gap:8px;align-items:center">
        <span class="badge badge-muted">${fmt(totCubic)} م³</span>
        <span class="badge badge-rust">بيع: ${fmt(totAmt)} ج</span>
        <span class="badge badge-muted">تكلفة: ${fmt(totCost)} ج</span>
      </div></div>
    <div style="font-size:11px;padding:6px 12px;background:#fff8f0;border-bottom:1px solid var(--sand-d);color:var(--muted)">⚠️ الأسعار الموضحة هي أسعار البيع للعميل — الأسعار بخلفية صفراء لم يُحدد لها سعر بيع</div>
    <div class="table-wrap"><table><thead><tr><th>الإيصال</th><th>تاريخ التحميل</th><th>تاريخ الإدخال</th><th>الموقع</th><th>الخامة</th><th>النوع</th><th>مكان التعتيق</th><th>قبل الخصم</th><th>خصم</th><th>الصافي م³</th><th>سعر البيع</th><th>إجمالي البيع</th><th>مُفوتر</th></tr></thead>
    <tbody>${(rows||[]).map(r=>{
      const net=r.gross_cubic-r.deduction, dedAmt=(r.deduction||0)*(r.deduction_price||0);
      const sp=getSellP(r.materials?.id,r.supply_type,r.site_id,r.loading_date);
      const hasSellP=sp&&(sp.sellT>0||sp.sellM>0);
      const sellT=hasSellP?sp.sellT:r.transport_price||0;
      const sellM=hasSellP?sp.sellM:r.material_price||0;
      const sellTotal=net*(sellT+sellM)-dedAmt;
      const rowBg=hasSellP?'':'background:#fffbeb';
      const priceDisplay=r.supply_type==='full_supply'
        ?`<span style="color:var(--success);font-weight:600">${fmt(sellT)}<br><span style="font-size:10px;color:var(--muted)">شامل</span></span>`
        :r.supply_type==='transport_only'
        ?`<span style="color:var(--teal)">${fmt(sellT)}<br><span style="font-size:10px;color:var(--muted)">نقل</span></span>`
        :r.supply_type==='material_only'
        ?`<span style="color:var(--gold)">${fmt(sellM)}<br><span style="font-size:10px;color:var(--muted)">حجر</span></span>`
        :`<span style="font-size:11px">مشال: ${fmt(sellT)}<br>حجر: ${fmt(sellM)}</span>`;
      return`<tr style="${rowBg}"><td><strong>${r.receipt_number}</strong></td><td class="td-muted">${r.loading_date}</td><td class="td-muted">${r.entry_date}</td><td>${r.sites?.name||''}</td><td>${r.materials?.name||''}</td><td><span class="badge ${supplyBadge(r.supply_type)}">${supplyLabel(r.supply_type)}</span></td><td class="td-muted">${r.aging_location||'—'}</td><td>${fmt(r.gross_cubic)}</td><td>${r.deduction>0?`<span style="color:var(--danger)">${fmt(r.deduction)}</span>`:'—'}</td><td><strong>${fmt(net)}</strong></td><td>${priceDisplay}${!hasSellP?'<br><span style="font-size:9px;color:var(--danger)">⚠️ سعر شراء</span>':''}</td><td><strong style="color:var(--rust)">${fmt(sellTotal)}</strong></td><td>${r.is_billed?'<span class="badge badge-success">✓</span>':'<span class="badge badge-muted">لا</span>'}</td></tr>`;}).join('')}
    <tr class="total-row"><td colspan="9">الإجمالي</td><td>${fmt(totCubic)} م³</td><td></td><td>${fmt(totAmt)}</td><td></td></tr></tbody></table></div></div>`;
  } else if (tab==='invoices') {
    let req=sb.from('invoices').select('invoice_number,issue_date,invoice_type,subtotal,discount,tax_rate,paid_amount,status,sites(name)').eq('client_id',parseInt(cid)).eq('is_active',true).neq('status','cancelled').order('issue_date',{ascending:false});
    if (sid) req=req.eq('site_id',parseInt(sid));
    if (from) req=req.gte('issue_date',from);
    if (to) req=req.lte('issue_date',to);
    const {data:rows}=await req;
    const statusL={draft:'مسودة',sent:'مُرسلة',partial:'جزئي',paid:'مدفوعة'};
    const statusB={draft:'badge-muted',sent:'badge-teal',partial:'badge-gold',paid:'badge-success'};
    wrap.innerHTML=`<div class="card"><div class="card-header"><span class="card-title">الفواتير (${(rows||[]).length})</span></div><div class="table-wrap"><table><thead><tr><th>رقم الفاتورة</th><th>التاريخ</th><th>الموقع</th><th>النوع</th><th>الإجمالي</th><th>المدفوع</th><th>المتبقي</th><th>الحالة</th></tr></thead>
    <tbody>${(rows||[]).map(r=>{const total=(r.subtotal-r.discount)*(1-r.tax_rate/100);return`<tr><td><strong>${r.invoice_number}</strong></td><td class="td-muted">${r.issue_date}</td><td>${r.sites?.name||''}</td><td class="td-muted">${r.invoice_type==='statement'?'مستخلص':'فاتورة'}</td><td><strong>${fmt(total)}</strong></td><td style="color:var(--success)">${fmt(r.paid_amount)}</td><td style="color:${(total-r.paid_amount)>0?'var(--danger)':'var(--success)'}"><strong>${fmt(total-r.paid_amount)}</strong></td><td><span class="badge ${statusB[r.status]||'badge-muted'}">${statusL[r.status]||r.status}</span></td></tr>`;}).join('')}</tbody></table></div></div>`;
  } else if (tab==='payments') {
    const [{data:allPay},{data:cashRows}]=await Promise.all([
      sb.from('payments').select('payment_date,amount,payment_method,reference_number,notes,invoices(invoice_number,client_id)').order('payment_date',{ascending:false}),
      sb.from('client_cash_receipts').select('id,payment_date,amount,payment_type,reference_number,notes').eq('client_id',parseInt(cid)).eq('is_active',true).order('payment_date',{ascending:false})
    ]);
    const invPay=(allPay||[]).filter(r=>r.invoices?.client_id==parseInt(cid));
    const totalInvPay=invPay.reduce((s,r)=>s+r.amount,0);
    const totalCash=(cashRows||[]).reduce((s,r)=>s+parseFloat(r.amount||0),0);
    const methodL={cash:'نقداً',bank_transfer:'تحويل بنكي',check:'شيك'};
    const typeL={cash:'نقدية',bank_transfer:'تحويل بنكي',check:'شيك'};
    wrap.innerHTML=`
    <div class="card" style="margin-bottom:16px">
      <div class="card-header">
        <span class="card-title">💵 استلامات نقدية مباشرة (${(cashRows||[]).length})</span>
        <div style="display:flex;gap:8px;align-items:center">
          <span class="badge badge-success">إجمالي: ${fmt(totalCash)} ج</span>
          <button class="btn btn-teal btn-sm" onclick="openClientCashModal()">＋ استلام جديد</button>
        </div>
      </div>
      <div class="table-wrap"><table><thead><tr><th>التاريخ</th><th>النوع</th><th>المبلغ</th><th>المرجع</th><th>ملاحظات</th><th></th></tr></thead>
      <tbody>${(cashRows||[]).length===0?'<tr><td colspan="6" style="text-align:center;color:var(--muted)">لا توجد استلامات مباشرة</td></tr>':(cashRows||[]).map(r=>`<tr>
        <td class="td-muted">${r.payment_date}</td>
        <td><span class="badge badge-teal">${typeL[r.payment_type]||r.payment_type}</span></td>
        <td><strong style="color:var(--success)">${fmt(r.amount)}</strong></td>
        <td class="td-muted">${r.reference_number||'—'}</td>
        <td class="td-muted">${r.notes||'—'}</td>
        <td><button class="btn btn-ghost btn-sm" onclick="openClientCashModal(${r.id})">✏️</button>
            <button class="btn btn-ghost btn-sm" onclick="deleteClientCashReceipt(${r.id})" style="color:var(--danger)">🗑</button></td>
      </tr>`).join('')}
      <tr class="total-row"><td colspan="2">الإجمالي</td><td>${fmt(totalCash)}</td><td colspan="3"></td></tr>
      </tbody></table></div>
    </div>
    <div class="card">
      <div class="card-header"><span class="card-title">📋 مدفوعات الفواتير (${invPay.length})</span><span class="badge badge-success">إجمالي: ${fmt(totalInvPay)} ج</span></div>
      <div class="table-wrap"><table><thead><tr><th>التاريخ</th><th>رقم الفاتورة</th><th>المبلغ</th><th>طريقة الدفع</th><th>المرجع</th><th>ملاحظات</th></tr></thead>
      <tbody>${invPay.map(r=>`<tr><td class="td-muted">${r.payment_date}</td><td>${r.invoices?.invoice_number||''}</td><td><strong style="color:var(--success)">${fmt(r.amount)}</strong></td><td>${methodL[r.payment_method]||r.payment_method}</td><td class="td-muted">${r.reference_number||'—'}</td><td class="td-muted">${r.notes||'—'}</td></tr>`).join('')}
      <tr class="total-row"><td colspan="2">الإجمالي</td><td>${fmt(totalInvPay)}</td><td colspan="3"></td></tr>
      </tbody></table></div>
    </div>`;
  } else if (tab==='ledger') {
    const fromD=from||'2000-01-01', toD=to||'2099-12-31';
    const [clientData,{data:invoicesL},{data:allPay},{data:cashRows}]=await Promise.all([
      qOne('clients',{eq:{id:parseInt(cid)}}),
      sb.from('invoices').select('issue_date,invoice_number,subtotal,discount,tax_rate,site_id,sites(name)').eq('client_id',parseInt(cid)).eq('is_active',true).neq('status','cancelled').gte('issue_date',fromD).lte('issue_date',toD).order('issue_date'),
      sb.from('payments').select('payment_date,amount,invoices(invoice_number,client_id)').gte('payment_date',fromD).lte('payment_date',toD).order('payment_date'),
      sb.from('client_cash_receipts').select('payment_date,amount,payment_type,reference_number,notes').eq('client_id',parseInt(cid)).eq('is_active',true).gte('payment_date',fromD).lte('payment_date',toD).order('payment_date')
    ]);
    const filtInv=(invoicesL||[]).filter(r=>!sid||String(r.site_id)===String(sid));
    const filtPay=(allPay||[]).filter(p=>p.invoices?.client_id==parseInt(cid));
    const openingBal=parseFloat(clientData?.opening_balance||0);
    const openingDate=clientData?.opening_date||null;
    const typeL={cash:'نقدية',bank_transfer:'تحويل بنكي',check:'شيك'};
    let balance=openingBal;
    const allRows=[
      ...filtInv.map(r=>({date:r.issue_date,type:'invoice',ref:r.invoice_number,site:r.sites?.name||'',debit:((r.subtotal||0)-(r.discount||0))*(1-(r.tax_rate||0)/100),credit:0})),
      ...filtPay.map(p=>({date:p.payment_date,type:'payment',ref:p.invoices?.invoice_number||'',site:'',debit:0,credit:p.amount})),
      ...(cashRows||[]).map(p=>({date:p.payment_date,type:'cash',ref:p.reference_number||(typeL[p.payment_type]||''),site:'',debit:0,credit:parseFloat(p.amount||0)}))
    ].sort((a,b)=>a.date<b.date?-1:1);
    let html=`<div class="card"><div class="card-header"><span class="card-title">📒 كشف الحساب الكامل</span><span class="badge badge-muted" style="font-size:11px">المبالغ بسعر البيع للعميل</span></div><div class="table-wrap"><table><thead><tr><th>التاريخ</th><th>البيان</th><th>الموقع</th><th>مدين (عليه)</th><th>دائن (له)</th><th>الرصيد</th></tr></thead><tbody>`;
    if (openingBal!==0) {
      html+=`<tr style="background:var(--sand);font-style:italic"><td class="td-muted">${openingDate||'—'}</td><td><span class="badge badge-muted">رصيد افتتاحي</span></td><td>—</td><td style="color:var(--rust)">${openingBal>0?fmt(openingBal):'—'}</td><td style="color:var(--success)">${openingBal<0?fmt(Math.abs(openingBal)):'—'}</td><td style="font-weight:700;color:${balance>0?'var(--danger)':'var(--success)'}">${fmt(Math.abs(balance))} ${balance>0?'عليه':'له'}</td></tr>`;
    }
    allRows.forEach(r=>{balance+=r.debit-r.credit;html+=`<tr><td class="td-muted">${r.date}</td><td>${r.type==='invoice'?`<span class="badge badge-rust">مستخلص</span> ${r.ref}`:r.type==='cash'?`<span class="badge badge-teal">نقدية</span> ${r.ref}`:`<span class="badge badge-success">دفعة</span> ${r.ref}`}</td><td class="td-muted">${r.site||'—'}</td><td style="color:var(--rust)">${r.debit>0?fmt(r.debit):'—'}</td><td style="color:var(--success)">${r.credit>0?fmt(r.credit):'—'}</td><td style="font-weight:700;color:${balance>0?'var(--danger)':'var(--success)'}">${fmt(Math.abs(balance))} ${balance>0?'عليه':'له'}</td></tr>`;});
    html+=`<tr class="total-row"><td colspan="5">الرصيد الختامي</td><td style="color:${balance>0?'var(--danger)':'var(--success)'};font-size:15px;font-weight:700">${fmt(Math.abs(balance))} ${balance>0?'عليه':'له'}</td></tr></tbody></table></div></div>`;
    wrap.innerHTML=html;
  }
}

// printClientAccount moved to unified print system above

let saCurrentTab='trips';
async function populateSupplierAccountDropdowns() { populateSelect('sa-supplier-sel',_cache.suppliers,'id',r=>r.name); }

async function loadSupplierAccount() {
  const sid=document.getElementById('sa-supplier-sel').value; if (!sid) return;
  const from=document.getElementById('sa-from').value, to=document.getElementById('sa-to').value;

  // الرصيد الافتتاحي الثابت للمورد
  const supplier=await qOne('suppliers',{eq:{id:parseInt(sid)}});
  const staticOpeningBal=parseFloat(supplier?.opening_balance||0);
  const openingDate=supplier?.opening_date||null;

  // ── حساب رصيد بداية الفترة (كل ما قبل تاريخ البداية) ──
  let periodOpeningBal = staticOpeningBal; // الافتراضي لو مفيش فترة
  if (from) {
    // رحلات قبل الفترة
    const {data:preR}=await sb.from('loading_receipts').select('gross_cubic,deduction,deduction_price,transport_price,trucks(supplier_id)').eq('is_active',true).lt('entry_date',from);
    const preTrips=(preR||[]).filter(r=>r.trucks?.supplier_id==parseInt(sid));
    const preTransp=preTrips.reduce((s,r)=>s+(r.gross_cubic-r.deduction)*r.transport_price-((r.deduction||0)*(r.deduction_price||0)),0);
    // دفعات قبل الفترة
    const {data:preP}=await sb.from('supplier_payments').select('amount').eq('supplier_id',parseInt(sid)).eq('is_active',true).lt('payment_date',from);
    const prePaid=(preP||[]).reduce((s,r)=>s+parseFloat(r.amount||0),0);
    // رصيد بداية الفترة = رصيد افتتاحي ثابت + مستحقات قبل الفترة - مدفوعات قبل الفترة
    periodOpeningBal = staticOpeningBal + preTransp - prePaid;
  }

  // رحلات الفترة المحددة
  let req=sb.from('loading_receipts').select('gross_cubic,deduction,deduction_price,transport_price,trucks(supplier_id)').eq('is_active',true);
  if (from) req=req.gte('entry_date',from);
  if (to) req=req.lte('entry_date',to);
  const {data:allR}=await req;
  const rows=(allR||[]).filter(r=>r.trucks?.supplier_id==parseInt(sid));
  const transpTotal=rows.reduce((s,r)=>s+(r.gross_cubic-r.deduction)*r.transport_price-((r.deduction||0)*(r.deduction_price||0)),0);

  // الدفعات في الفترة المحددة
  let pReq=sb.from('supplier_payments').select('amount').eq('supplier_id',parseInt(sid)).eq('is_active',true);
  if (from) pReq=pReq.gte('payment_date',from);
  if (to) pReq=pReq.lte('payment_date',to);
  const {data:pRows}=await pReq;
  const paidTotal=(pRows||[]).reduce((s,r)=>s+parseFloat(r.amount||0),0);

  const totalOwed=periodOpeningBal+transpTotal; // إجمالي المستحقات = رصيد سابق + مستحقات الفترة
  const balance=totalOwed-paidTotal;             // الرصيد المتبقي

  document.getElementById('sa-trips').textContent=rows.length;
  document.getElementById('sa-cubic').textContent=fmt(rows.reduce((s,r)=>s+(r.gross_cubic-r.deduction),0));
  document.getElementById('sa-transport-total').textContent=fmt(totalOwed);
  document.getElementById('sa-paid-total').textContent=fmt(paidTotal);
  document.getElementById('sa-balance').textContent=fmt(balance);
  const {count:tc}=await sb.from('trucks').select('id',{count:'exact',head:true}).eq('supplier_id',parseInt(sid)).eq('is_active',true);
  document.getElementById('sa-trucks-count').textContent=tc||0;

  // عرض رصيد بداية الفترة
  let infoEl=document.getElementById('sa-opening-info');
  if (infoEl) {
    let infoHtml='';
    if (from && periodOpeningBal!==0) {
      // رصيد ديناميكي محسوب من الفترة السابقة
      infoHtml+=`<div style="background:#EDF5FF;border:1.5px solid #C5DEFF;border-radius:8px;padding:10px 16px;margin-bottom:12px;font-size:13px;display:flex;align-items:center;justify-content:space-between;gap:12px">
        <div>
          📌 <strong>رصيد بداية الفترة</strong>
          <span style="color:var(--muted);font-size:12px"> (قبل ${from})</span>
        </div>
        <div style="font-size:16px;font-weight:800;color:${periodOpeningBal>0?'var(--rust)':'var(--success)'}">
          ${fmt(Math.abs(periodOpeningBal))} ج.م
          <span style="font-size:12px;font-weight:600">${periodOpeningBal>0?'(مستحق له)':'(دائن)'}</span>
        </div>
      </div>`;
    } else if (!from && staticOpeningBal!==0) {
      // رصيد افتتاحي ثابت (بدون فلتر فترة)
      infoHtml+=`<div style="background:var(--sand);border:1px solid var(--sand-dd);border-radius:8px;padding:10px 14px;margin-bottom:12px;font-size:13px">
        📊 <strong>رصيد افتتاحي:</strong> ${fmt(Math.abs(staticOpeningBal))} جنيه
        <span style="color:${staticOpeningBal>0?'var(--success)':'var(--danger)'}">${staticOpeningBal>0?'(مستحق له)':'(عليه)'}</span>
        ${openingDate?`<span class="td-muted"> | من تاريخ: ${openingDate}</span>`:''}
      </div>`;
    }
    infoEl.innerHTML=infoHtml;
  }

  // حفظ رصيد بداية الفترة للاستخدام في كشف الحساب والطباعة
  window._saPeriodOpeningBal = periodOpeningBal;
  window._saPeriodFrom = from;

  saCurrentTab=saCurrentTab||'trips';
  saTab(saCurrentTab,document.getElementById('sa-tab-'+saCurrentTab));
}

function openSupplierPaymentModal(editId) {
  const sid=document.getElementById('sa-supplier-sel').value;
  if (!sid) { toast('اختر مورداً أولاً',true); return; }
  document.getElementById('sup-pay-id').value=editId||'';
  document.getElementById('sup-pay-modal-title').textContent=editId?'تعديل الدفعة':'💰 تسجيل دفعة / عهدة للمورد';
  document.getElementById('sup-pay-date').value=today();
  document.getElementById('sup-pay-amount').value='';
  document.getElementById('sup-pay-ref').value='';
  document.getElementById('sup-pay-notes').value='';
  document.getElementById('sup-pay-type').value='cash';
  if (editId) {
    qOne('supplier_payments',{eq:{id:editId}}).then(r=>{
      if(!r) return;
      document.getElementById('sup-pay-date').value=r.payment_date||today();
      document.getElementById('sup-pay-amount').value=r.amount||'';
      document.getElementById('sup-pay-type').value=r.payment_type||'cash';
      document.getElementById('sup-pay-ref').value=r.reference_number||'';
      document.getElementById('sup-pay-notes').value=r.notes||'';
    });
  }
  openModal('supplier-payment-modal');
}

async function saveSupplierPayment() {
  const sid=document.getElementById('sa-supplier-sel').value; if (!sid) return;
  const id=document.getElementById('sup-pay-id').value;
  const amount=parseFloat(document.getElementById('sup-pay-amount').value);
  const date=document.getElementById('sup-pay-date').value;
  if (!amount||amount<=0){toast('أدخل مبلغاً صحيحاً',true);return;}
  if (!date){toast('أدخل التاريخ',true);return;}
  const data={supplier_id:parseInt(sid),amount,payment_date:date,payment_type:document.getElementById('sup-pay-type').value,reference_number:document.getElementById('sup-pay-ref').value||null,notes:document.getElementById('sup-pay-notes').value||null};
  if (id) await upd('supplier_payments',data,{id:parseInt(id)});
  else await ins('supplier_payments',data);
  closeModal('supplier-payment-modal');
  loadSupplierAccount();
  toast('✅ تم تسجيل الدفعة');
}

async function deleteSupplierPayment(id) {
  if (!confirm('حذف هذه الدفعة؟')) return;
  await upd('supplier_payments',{is_active:false},{id});
  loadSupplierAccount();
  toast('تم الحذف');
}

// ── Client Cash Receipts ──
function openClientCashModal(editId) {
  const cid = document.getElementById('ca-client-sel').value;
  if (!cid) { toast('اختر عميلاً أولاً', true); return; }
  document.getElementById('ca-cash-id').value = editId || '';
  document.getElementById('ca-cash-type').value = 'cash';
  document.getElementById('ca-cash-date').value = today();
  document.getElementById('ca-cash-amount').value = '';
  document.getElementById('ca-cash-ref').value = '';
  document.getElementById('ca-cash-notes').value = '';
  openModal('client-cash-modal');
}

async function saveClientCashReceipt() {
  const cid = document.getElementById('ca-client-sel').value; if (!cid) return;
  const id  = document.getElementById('ca-cash-id').value;
  const amount = parseFloat(document.getElementById('ca-cash-amount').value);
  const date   = document.getElementById('ca-cash-date').value;
  if (!amount || amount <= 0) { toast('أدخل مبلغاً صحيحاً', true); return; }
  if (!date) { toast('أدخل التاريخ', true); return; }
  const data = {
    client_id: parseInt(cid),
    amount,
    payment_date: date,
    payment_type: document.getElementById('ca-cash-type').value,
    reference_number: document.getElementById('ca-cash-ref').value || null,
    notes: document.getElementById('ca-cash-notes').value || null,
    is_active: true
  };
  if (id) await upd('client_cash_receipts', data, {id: parseInt(id)});
  else    await ins('client_cash_receipts', data);
  closeModal('client-cash-modal');
  caRefresh();
  toast('✅ تم تسجيل المبلغ المستلم');
}

async function deleteClientCashReceipt(id) {
  if (!confirm('حذف هذا الاستلام؟')) return;
  await upd('client_cash_receipts', {is_active: false}, {id});
  caRefresh();
  toast('تم الحذف');
}

async function saTab(tab,btn) {
  saCurrentTab=tab;
  document.querySelectorAll('#page-supplier-account .btn').forEach(b=>{b.className=b.className.replace('btn-primary','btn-secondary');});
  if (btn) btn.className=btn.className.replace('btn-secondary','btn-primary');
  const suppId=document.getElementById('sa-supplier-sel').value; if (!suppId) return;
  const from=document.getElementById('sa-from').value, to=document.getElementById('sa-to').value;
  const wrap=document.getElementById('sa-content');
  if (tab==='trips') {
    let req=sb.from('loading_receipts').select('receipt_number,loading_date,entry_date,supply_type,gross_cubic,deduction,deduction_price,transport_price,clients(name),sites(name),materials(name),trucks(tractor_plate,trailer_plate,supplier_id)').eq('is_active',true).order('entry_date',{ascending:false});
    if (from) req=req.gte('entry_date',from);
    if (to) req=req.lte('entry_date',to);
    const {data:allR}=await req;
    const rows=(allR||[]).filter(r=>r.trucks?.supplier_id==parseInt(suppId));
    const totNet=rows.reduce((s,r)=>s+(r.gross_cubic-r.deduction),0);
    const totT=rows.reduce((s,r)=>s+(r.gross_cubic-r.deduction)*r.transport_price-((r.deduction||0)*(r.deduction_price||0)),0);
    wrap.innerHTML=`<div class="card"><div class="card-header"><span class="card-title">الرحلات (${rows.length})</span><span class="badge badge-gold">مستحقات النولون: ${fmt(totT)}</span></div><div class="table-wrap"><table><thead><tr><th>الايصال</th><th>تاريخ التحميل</th><th>العميل</th><th>الموقع</th><th>الخامة</th><th>السيارة</th><th>المقطورة</th><th>النوع</th><th>قبل الخصم م³</th><th>خصم م³</th><th>سعر م الخصم</th><th>صافي م³</th><th>سعر النقل</th><th>نولون الرحلة</th></tr></thead>
    <tbody>${rows.map(r=>{const net=r.gross_cubic-r.deduction;const tripT=net*r.transport_price-((r.deduction||0)*(r.deduction_price||0));return`<tr><td><strong>${r.receipt_number}</strong></td><td class="td-muted">${r.loading_date}</td><td>${r.clients?.name||''}</td><td>${r.sites?.name||''}</td><td>${r.materials?.name||''}</td><td><strong>${r.trucks?.tractor_plate||''}</strong></td><td class="td-muted">${r.trucks?.trailer_plate||'—'}</td><td><span class="badge ${supplyBadge(r.supply_type)}">${supplyLabel(r.supply_type)}</span></td><td>${fmt(r.gross_cubic)}</td><td>${r.deduction>0?`<span style="color:var(--danger);font-weight:600">${fmt(r.deduction)}</span>`:'—'}</td><td>${r.deduction>0?(r.deduction_price>0?`<span style="color:var(--danger)">${fmt(r.deduction_price)}</span>`:'—'):'—'}</td><td><strong>${fmt(net)}</strong></td><td>${fmt(r.transport_price)}</td><td><strong style="color:var(--rust)">${fmt(tripT)}</strong></td></tr>`;}).join('')}
    <tr class="total-row"><td colspan="11">الإجمالي</td><td>${fmt(totNet)} م³</td><td></td><td>${fmt(totT)}</td></tr></tbody></table></div></div>`;
  } else if (tab==='trucks') {
    const {data:trucks}=await sb.from('trucks').select('id,tractor_plate,trailer_plate,cubic_capacity').eq('supplier_id',parseInt(suppId)).eq('is_active',true);
    const stats={};
    for (const t of (trucks||[])) {
      let req=sb.from('loading_receipts').select('gross_cubic,deduction,deduction_price,transport_price').eq('truck_id',t.id).eq('is_active',true);
      if (from) req=req.gte('entry_date',from);
      if (to) req=req.lte('entry_date',to);
      const {data:tr}=await req;
      stats[t.id]={trips:(tr||[]).length,cubic:(tr||[]).reduce((s,r)=>s+(r.gross_cubic-r.deduction),0),total:(tr||[]).reduce((s,r)=>s+(r.gross_cubic-r.deduction)*r.transport_price-((r.deduction||0)*(r.deduction_price||0)),0)};
    }
    wrap.innerHTML=`<div class="card"><div class="card-header"><span class="card-title">السيارات وأدائها</span></div><div class="table-wrap"><table><thead><tr><th>رقم الجرار</th><th>رقم المقطورة</th><th>التكعيب م³</th><th>عدد الرحلات</th><th>إجمالي م³</th><th>إجمالي النولون</th></tr></thead>
    <tbody>${(trucks||[]).map(t=>`<tr><td><strong>${t.tractor_plate}</strong></td><td class="td-muted">${t.trailer_plate||'—'}</td><td>${t.cubic_capacity}</td><td>${stats[t.id]?.trips||0}</td><td>${fmt(stats[t.id]?.cubic||0)}</td><td><strong style="color:var(--rust)">${fmt(stats[t.id]?.total||0)}</strong></td></tr>`).join('')}</tbody></table></div></div>`;
  } else if (tab==='payments') {
    let pReq=sb.from('supplier_payments').select('id,payment_date,payment_type,amount,reference_number,notes').eq('supplier_id',parseInt(suppId)).eq('is_active',true).order('payment_date',{ascending:false});
    if (from) pReq=pReq.gte('payment_date',from);
    if (to) pReq=pReq.lte('payment_date',to);
    const {data:pRows}=await pReq;
    const paidTotal=(pRows||[]).reduce((s,r)=>s+parseFloat(r.amount||0),0);
    const typeL={cash:'نقدية',custody:'عهدة',bank_transfer:'تحويل بنكي'};
    wrap.innerHTML=`<div class="card"><div class="card-header"><span class="card-title">💰 الدفعات والعهد (${(pRows||[]).length})</span>
      <div style="display:flex;gap:8px;align-items:center">
        <span class="badge badge-success">إجمالي المدفوع: ${fmt(paidTotal)}</span>
        <button class="btn btn-primary btn-sm" onclick="openSupplierPaymentModal()">＋ دفعة جديدة</button>
      </div></div>
    <div class="table-wrap"><table><thead><tr><th>#</th><th>التاريخ</th><th>النوع</th><th>المبلغ</th><th>المرجع</th><th>ملاحظات</th><th>إجراءات</th></tr></thead>
    <tbody>${(pRows||[]).map((r,i)=>`<tr><td class="td-muted">${i+1}</td><td class="td-muted">${r.payment_date}</td>
      <td><span class="badge ${r.payment_type==='cash'?'badge-teal':r.payment_type==='custody'?'badge-gold':'badge-muted'}">${typeL[r.payment_type]||r.payment_type}</span></td>
      <td><strong style="color:var(--success)">${fmt(r.amount)}</strong></td>
      <td class="td-muted">${r.reference_number||'—'}</td>
      <td class="td-muted">${r.notes||'—'}</td>
      <td><button class="btn btn-ghost btn-sm" onclick="openSupplierPaymentModal(${r.id})">✏️</button>
      <button class="btn btn-ghost btn-sm" style="color:var(--danger)" onclick="deleteSupplierPayment(${r.id})">🗑</button></td></tr>`).join('')||'<tr><td colspan="7" style="text-align:center;padding:20px;color:var(--muted)">لا توجد دفعات مسجلة</td></tr>'}
    <tr class="total-row"><td colspan="3">الإجمالي</td><td>${fmt(paidTotal)}</td><td colspan="3"></td></tr>
    </tbody></table></div></div>`;
  } else if (tab==='ledger') {
    // كشف حساب شامل للمورد
    const supplier=await qOne('suppliers',{eq:{id:parseInt(suppId)}});
    const staticOpeningBal=parseFloat(supplier?.opening_balance||0);
    const openingDate=supplier?.opening_date||null;
    const fromD=from||'2000-01-01', toD=to||'2099-12-31';

    // رصيد بداية الفترة = محسوب ديناميكياً (مخزن من loadSupplierAccount) أو الافتتاحي الثابت
    const periodOpeningBal = (from && window._saPeriodFrom===from && window._saPeriodOpeningBal!==undefined)
      ? window._saPeriodOpeningBal
      : staticOpeningBal;
    const showPeriodLabel = !!from; // لو في فترة محددة، اعرض "رصيد بداية الفترة"

    let rReq=sb.from('loading_receipts').select('loading_date,entry_date,receipt_number,gross_cubic,deduction,deduction_price,transport_price,clients(name),sites(name),trucks(supplier_id)').eq('is_active',true).gte('entry_date',fromD).lte('entry_date',toD).order('entry_date');
    let pReq=sb.from('supplier_payments').select('payment_date,amount,payment_type,reference_number').eq('supplier_id',parseInt(suppId)).eq('is_active',true).gte('payment_date',fromD).lte('payment_date',toD).order('payment_date');
    const [{data:allR},{data:pRows}]=await Promise.all([rReq,pReq]);
    const receipts=(allR||[]).filter(r=>r.trucks?.supplier_id==parseInt(suppId));
    const typeL={cash:'نقدية',custody:'عهدة',bank_transfer:'تحويل'};
    const allRows=[
      ...receipts.map(r=>({date:r.loading_date,type:'transport',ref:r.receipt_number,client:r.clients?.name||'',site:r.sites?.name||'',deduction:r.deduction||0,deduction_price:r.deduction_price||0,debit:(r.gross_cubic-r.deduction)*r.transport_price-((r.deduction||0)*(r.deduction_price||0)),credit:0})),
      ...(pRows||[]).map(p=>({date:p.payment_date,type:'payment',ref:p.reference_number||'—',client:'',site:typeL[p.payment_type]||p.payment_type,deduction:0,deduction_price:0,debit:0,credit:parseFloat(p.amount||0)}))
    ].sort((a,b)=>a.date<b.date?-1:1);
    let balance=periodOpeningBal;
    let html=`<div class="card"><div class="card-header"><span class="card-title">📒 كشف حساب المورد الكامل</span><button class="btn btn-secondary btn-sm" onclick="printSupplierLedger()">🖨 طباعة</button></div>
    <div class="table-wrap"><table><thead><tr><th>التاريخ</th><th>البيان</th><th>العميل/الموقع</th><th>خصم م³</th><th>سعر م الخصم</th><th>مستحق للمورد</th><th>مدفوع للمورد</th><th>الرصيد</th></tr></thead><tbody>`;
    if (periodOpeningBal!==0) {
      const balLabel = showPeriodLabel ? 'رصيد بداية الفترة' : 'رصيد افتتاحي';
      const balDate  = showPeriodLabel ? `قبل ${from}` : (openingDate||'—');
      html+=`<tr style="background:#EDF5FF;font-style:italic"><td class="td-muted" style="font-size:11px">${balDate}</td><td><span class="badge badge-muted">${balLabel}</span></td><td>—</td><td>—</td><td>—</td><td style="color:var(--rust)">${periodOpeningBal>0?fmt(periodOpeningBal):'—'}</td><td>${periodOpeningBal<0?fmt(Math.abs(periodOpeningBal)):'—'}</td><td style="font-weight:700;color:${balance>0?'var(--success)':'var(--danger)'}">${fmt(Math.abs(balance))} ${balance>0?'مستحق له':'عليه'}</td></tr>`;
    }
    allRows.forEach(r=>{
      balance+=r.debit-r.credit;
      html+=`<tr><td class="td-muted">${r.date}</td>
        <td>${r.type==='transport'?`<span class="badge badge-rust">نولون</span> ${r.ref}`:`<span class="badge badge-success">دفعة</span>`}</td>
        <td class="td-muted">${r.client?r.client+(r.site?' / '+r.site:''):r.site||'—'}</td>
        <td style="color:var(--danger)">${r.deduction>0?fmt(r.deduction):'—'}</td>
        <td style="color:var(--danger)">${r.deduction>0&&r.deduction_price>0?fmt(r.deduction_price):'—'}</td>
        <td style="color:var(--rust)">${r.debit>0?fmt(r.debit):'—'}</td>
        <td style="color:var(--success)">${r.credit>0?fmt(r.credit):'—'}</td>
        <td style="font-weight:700;color:${balance>0?'var(--success)':'var(--danger)'}">${fmt(Math.abs(balance))} ${balance>0?'مستحق له':'عليه'}</td></tr>`;
    });
    html+=`<tr class="total-row"><td colspan="7">الرصيد الختامي</td><td style="color:${balance>0?'var(--success)':'var(--danger)'};font-size:15px;font-weight:700">${fmt(Math.abs(balance))} ${balance>0?'مستحق له':'عليه'}</td></tr></tbody></table></div></div>`;
    wrap.innerHTML=html;
  } else if (tab==='summary') {
    let req=sb.from('loading_receipts').select('loading_date,gross_cubic,deduction,deduction_price,transport_price,trucks(supplier_id)').eq('is_active',true);
    if (from) req=req.gte('loading_date',from);
    if (to) req=req.lte('loading_date',to);
    const {data:summaryR}=await req;
    const rows=(summaryR||[]).filter(r=>r.trucks?.supplier_id==parseInt(suppId));
    const monthly={};
    rows.forEach(r=>{const m=r.loading_date.substring(0,7);if(!monthly[m])monthly[m]={trips:0,cubic:0,total:0};monthly[m].trips++;monthly[m].cubic+=r.gross_cubic-r.deduction;monthly[m].total+=(r.gross_cubic-r.deduction)*r.transport_price-((r.deduction||0)*(r.deduction_price||0));});
    const months=Object.entries(monthly).sort((a,b)=>b[0]<a[0]?-1:1);
    const totT=months.reduce((s,[,v])=>s+v.total,0);
    wrap.innerHTML=`<div class="card"><div class="card-header"><span class="card-title">الملخص الشهري</span><span class="badge badge-gold">إجمالي: ${fmt(totT)}</span></div><div class="table-wrap"><table><thead><tr><th>الشهر</th><th>عدد الرحلات</th><th>إجمالي م³</th><th>إجمالي النولون</th></tr></thead>
    <tbody>${months.map(([m,v])=>`<tr><td><strong>${m}</strong></td><td>${v.trips}</td><td>${fmt(v.cubic)}</td><td><strong style="color:var(--rust)">${fmt(v.total)}</strong></td></tr>`).join('')}
    <tr class="total-row"><td>الإجمالي</td><td>${months.reduce((s,[,v])=>s+v.trips,0)}</td><td>${fmt(months.reduce((s,[,v])=>s+v.cubic,0))}</td><td>${fmt(totT)}</td></tr></tbody></table></div></div>`;
  }
}

// printSupplierAccount + printCurrentPage moved to unified print system above

async function printSupplierAccount() {
  const sid=document.getElementById('sa-supplier-sel').value;
  if (!sid) { toast('اختر مورداً أولاً',true); return; }
  await printSupplierLedger();
}

async function printSupplierLedger() {
  const suppId=document.getElementById('sa-supplier-sel').value; if (!suppId) return;
  const from=document.getElementById('sa-from').value, to=document.getElementById('sa-to').value;
  const supplier=await qOne('suppliers',{eq:{id:parseInt(suppId)}});
  const staticOpeningBal=parseFloat(supplier?.opening_balance||0);
  const openingDate=supplier?.opening_date||null;
  const fromD=from||'2000-01-01', toD=to||'2099-12-31';

  // ── حساب رصيد بداية الفترة ديناميكياً ──
  let periodOpeningBal = staticOpeningBal;
  if (from) {
    const {data:preR}=await sb.from('loading_receipts').select('gross_cubic,deduction,deduction_price,transport_price,trucks(supplier_id)').eq('is_active',true).lt('entry_date',from);
    const preTrips=(preR||[]).filter(r=>r.trucks?.supplier_id==parseInt(suppId));
    const preTransp=preTrips.reduce((s,r)=>s+(r.gross_cubic-r.deduction)*r.transport_price-((r.deduction||0)*(r.deduction_price||0)),0);
    const {data:preP}=await sb.from('supplier_payments').select('amount').eq('supplier_id',parseInt(suppId)).eq('is_active',true).lt('payment_date',from);
    const prePaid=(preP||[]).reduce((s,r)=>s+parseFloat(r.amount||0),0);
    periodOpeningBal = staticOpeningBal + preTransp - prePaid;
  }
  const showPeriodLabel = !!from;

  let rReq=sb.from('loading_receipts').select('loading_date,entry_date,receipt_number,gross_cubic,deduction,deduction_price,transport_price,material_price,supply_type,water_bond_number,aging_location,is_pending_cubic,clients(name),sites(name),materials(name),trucks(tractor_plate,trailer_plate,supplier_id)').eq('is_active',true).gte('entry_date',fromD).lte('entry_date',toD).order('entry_date');
  let pReq=sb.from('supplier_payments').select('payment_date,amount,payment_type,reference_number,notes').eq('supplier_id',parseInt(suppId)).eq('is_active',true).gte('payment_date',fromD).lte('payment_date',toD).order('payment_date');
  const [{data:allR},{data:pRows}]=await Promise.all([rReq,pReq]);

  const receipts=(allR||[]).filter(r=>r.trucks?.supplier_id==parseInt(suppId));
  const transpTotal=receipts.reduce((s,r)=>s+(r.gross_cubic-r.deduction)*r.transport_price-((r.deduction||0)*(r.deduction_price||0)),0);
  const paidTotal=(pRows||[]).reduce((s,r)=>s+parseFloat(r.amount||0),0);
  const totalOwed=periodOpeningBal+transpTotal;  // رصيد بداية الفترة + مستحقات الفترة
  const balance=totalOwed-paidTotal;
  const color=await getSetting('company_print_color','#2563EB');
  const typePayL={cash:'نقدية',custody:'عهدة',bank_transfer:'تحويل بنكي'};
  const periodLabel=from?`من ${from} إلى ${to||today()}`:'كامل الفترة';

  // تجميع الخامات مع مكان التعتيق (= الموقع) — كل سعر مختلف = بند منفصل
  const matSummary={};
  receipts.forEach(r=>{
    const mat=r.materials?.name||'غير محدد';
    const aging=r.sites?.name||'—';
    const price=r.transport_price||0;
    const key=mat+'||'+aging+'||'+price;
    if(!matSummary[key]) matSummary[key]={mat,aging,qty:0,total:0,price,key};
    matSummary[key].qty+=r.gross_cubic-r.deduction;
    matSummary[key].total+=(r.gross_cubic-r.deduction)*price-((r.deduction||0)*(r.deduction_price||0));
  });
  const summaryKeys=Object.keys(matSummary);
  const totalQty=receipts.reduce((s,r)=>s+(r.gross_cubic-r.deduction),0);

  // ترتيب الخامات الفريدة (خامة+موقع بدون سعر) بنفس ترتيب أول ظهورها في matSummary
  const matSiteOrder=[];
  summaryKeys.forEach(k=>{
    const ms=k.split('||').slice(0,2).join('||');
    if(!matSiteOrder.includes(ms)) matSiteOrder.push(ms);
  });

  // رتّب الإيصالات: أولاً بترتيب الخامة+الموقع، ثم بالسعر، ثم بالتاريخ
  const receiptsSorted=[...receipts].sort((a,b)=>{
    const msA=(a.materials?.name||'غير محدد')+'||'+(a.sites?.name||'—');
    const msB=(b.materials?.name||'غير محدد')+'||'+(b.sites?.name||'—');
    const iA=matSiteOrder.indexOf(msA), iB=matSiteOrder.indexOf(msB);
    if(iA!==iB) return iA-iB;
    // نفس الخامة+الموقع → رتّب بالسعر
    const pA=a.transport_price||0, pB=b.transport_price||0;
    if(pA!==pB) return pA-pB;
    // نفس السعر → رتّب بالتاريخ
    return (a.loading_date||'').localeCompare(b.loading_date||'');
  });

  await openPrintWindow('كشف حساب مورد — '+(supplier?.name||''), async()=>{

    // ── ١. رصيد بداية الفترة بارز (لو موجود) ──
    const openingLabel = showPeriodLabel ? `رصيد بداية الفترة (قبل ${from})` : `رصيد سابق (قبل بداية البيانات)`;
    const openingBanner = periodOpeningBal!==0 ? `
    <div style="background:#EDF5FF;border:1.5px solid #C5DEFF;border-radius:8px;padding:6px 12px;margin-bottom:8px;display:flex;align-items:center;justify-content:space-between;font-size:13px">
      <span style="color:#1a3a6e;font-weight:600">📌 ${openingLabel}</span>
      <span style="font-size:16px;font-weight:800;color:${color}">${fmt(Math.abs(periodOpeningBal))} ج.م ${periodOpeningBal<0?'(دائن)':''}</span>
    </div>` : '';

    // ── ٢. ملخص الخامات — مرتّب بنفس ترتيب خامة+موقع، والأسعار المختلفة تحت بعض ──
    const matRows=summaryKeys.sort((a,b)=>{
      const msA=a.split('||').slice(0,2).join('||');
      const msB=b.split('||').slice(0,2).join('||');
      const iA=matSiteOrder.indexOf(msA), iB=matSiteOrder.indexOf(msB);
      if(iA!==iB) return iA-iB;
      // نفس الخامة+الموقع → رتّب بالسعر تصاعدياً
      return (parseFloat(a.split('||')[2])||0)-(parseFloat(b.split('||')[2])||0);
    }).map(k=>{
      const v=matSummary[k];
      return`<tr>
        <td>${v.mat}</td>
        <td style="text-align:center;color:#5a4e40">${v.aging||'—'}</td>
        <td style="text-align:center">${fmt(v.qty)} م³</td>
        <td style="text-align:center">${fmt(v.price)} ج.م/م³</td>
        <td style="text-align:center;font-weight:700;color:${color}">${fmt(v.total)} ج.م</td>
      </tr>`;
    }).join('');

    // ── ٣. بطاقات ملخص الحساب ──
    const summaryCards=`
    <div style="margin:8px 0">
      <div style="font-size:11px;font-weight:700;color:#4a6080;margin-bottom:6px;padding-bottom:4px;border-bottom:1.5px solid #C5DEFF;letter-spacing:.3px">ملخص الحساب</div>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;text-align:center">
        <div style="background:#EDF5FF;border:1px solid #C5DEFF;border-radius:7px;padding:7px 6px">
          <div style="font-size:9px;color:#5a7a99;margin-bottom:3px;font-weight:600">${showPeriodLabel?'رصيد بداية الفترة':'رصيد سابق'}</div>
          <div style="font-size:14px;font-weight:800;color:${color}">${fmt(Math.abs(periodOpeningBal))}</div>
          <div style="font-size:9px;color:#a0b8cc;margin-top:2px">ج.م${periodOpeningBal<0?' (دائن)':''}</div>
        </div>
        <div style="background:#EDF5FF;border:1px solid #C5DEFF;border-radius:7px;padding:7px 6px">
          <div style="font-size:9px;color:#5a7a99;margin-bottom:3px;font-weight:600">إجمالي المديونية</div>
          <div style="font-size:14px;font-weight:800;color:${color}">${fmt(transpTotal)}</div>
          <div style="font-size:9px;color:#a0b8cc;margin-top:2px">ج.م</div>
        </div>
        <div style="background:#f0faf5;border:1px solid #a8dcbe;border-radius:7px;padding:7px 6px">
          <div style="font-size:9px;color:#5a7a99;margin-bottom:3px;font-weight:600">إجمالي المدفوع</div>
          <div style="font-size:14px;font-weight:800;color:#16a34a">${fmt(paidTotal)}</div>
          <div style="font-size:9px;color:#a0b8cc;margin-top:2px">ج.م</div>
        </div>
        <div style="background:${balance>0?'#EDF5FF':'#f0faf5'};border:1.5px solid ${balance>0?color:'#a8dcbe'};border-radius:7px;padding:7px 6px">
          <div style="font-size:9px;color:#5a7a99;margin-bottom:3px;font-weight:600">الرصيد الحالي</div>
          <div style="font-size:14px;font-weight:800;color:${balance>0?color:'#16a34a'}">${fmt(Math.abs(balance))}</div>
          <div style="font-size:9px;font-weight:700;color:${balance>0?color:'#16a34a'};margin-top:2px">${balance>0?'مستحق له':'رصيد دائن'}</div>
        </div>
      </div>
    </div>`;

    // ── ٤. جدول تفاصيل الرحلات ──
    // الأعمدة الثابتة: #، التاريخ+الموقع، الخامة، بون، جرار، مقطورة، [خصم م³، سعر م الخصم]، كمية م³، السعر، الإجمالي
    // عدد الأعمدة: #، تاريخ، موقع، خامة، بون، جرار، مقطورة، [خصم×2]، كمية، سعر، إجمالي
    let rowNum=0;
    const hasDeduction=receipts.some(r=>r.deduction>0);
    const colCount = hasDeduction ? 12 : 10;
    const detailRows=receiptsSorted.map(r=>{
      rowNum++;
      const net=r.gross_cubic-r.deduction;
      const total=net*r.transport_price;
      const underCubic=(r.gross_cubic||0)===0 || !!r.is_pending_cubic;
      const rowStyle=underCubic ? 'background:#fff7ed;border-right:3px solid #f97316;' : '';
      const underBadge=underCubic ? `<span style="background:#f97316;color:#fff;font-size:8px;padding:1px 4px;border-radius:6px;font-weight:700;margin-left:3px">⚠ تحت التكعيب</span>` : '';
      return`<tr style="${rowStyle}">
        <td style="text-align:center;color:#5a7a99;width:20px;padding:2px 3px">${rowNum}</td>
        <td style="text-align:center;white-space:nowrap;padding:2px 4px">${r.loading_date}</td>
        <td style="text-align:center;padding:2px 4px">${r.sites?.name||'—'}</td>
        <td style="padding:2px 4px">${r.materials?.name||'—'}</td>
        <td style="text-align:center;padding:2px 4px">${r.receipt_number||'—'}${underBadge}</td>
        <td style="text-align:center;padding:2px 4px"><strong>${r.trucks?.tractor_plate||'—'}</strong></td>
        <td style="text-align:center;color:#4a6080;padding:2px 4px">${r.trucks?.trailer_plate||'—'}</td>
        ${hasDeduction?`
        <td style="text-align:center;color:#dc2626;padding:2px 4px">${r.deduction>0?fmt(r.deduction):'—'}</td>
        <td style="text-align:center;color:#dc2626;padding:2px 4px">${r.deduction>0&&r.deduction_price>0?fmt(r.deduction_price):'—'}</td>`:''}
        <td style="text-align:center;font-weight:700;padding:2px 4px;${underCubic?'color:#f97316;':''}">${underCubic&&(r.gross_cubic||0)===0?'<strong style="color:#f97316">—</strong>':fmt(net)}</td>
        <td style="text-align:center;padding:2px 4px">${fmt(r.transport_price)}</td>
        <td style="text-align:center;font-weight:700;color:${color};padding:2px 4px">${fmt(total)}</td>
      </tr>`;
    }).join('');

    // سطر الإجمالي: كمية تحت كمية، سعر فاضي، إجمالي تحت إجمالي
    const deductionHeaders = hasDeduction
      ? `<th style="text-align:center;background:#b91c1c">خصم م³</th><th style="text-align:center;background:#b91c1c">سعر م الخصم</th>`
      : '';
    const totalColspan = colCount - 3; // أعمدة قبل [كمية، سعر، إجمالي]

    // ── ٥. جدول الدفعات ──
    let paymentsSection='';
    if ((pRows||[]).length>0) {
      const payRows=(pRows||[]).map((p,i)=>`<tr>
        <td style="text-align:center;color:#8a7a65">${i+1}</td>
        <td style="text-align:center">${p.payment_date}</td>
        <td style="text-align:center"><span style="background:#d3f0e4;color:#1E7A4E;padding:2px 10px;border-radius:12px;font-size:10px;font-weight:600">${typePayL[p.payment_type]||p.payment_type}</span></td>
        <td style="text-align:center;color:#5a4e40">${p.reference_number||'—'}</td>
        <td style="text-align:center;color:#5a4e40">${p.notes||'—'}</td>
        <td style="text-align:center;font-weight:700;color:#16a34a">${fmt(p.amount)} ج.م</td>
      </tr>`).join('');
      paymentsSection=`
      <div style="margin-top:10px">
        <div style="background:#4A90D9;color:#fff;padding:5px 12px;border-radius:6px;margin-bottom:6px;font-size:11px;font-weight:700">💰 الدفعات والعهد المصروفة</div>
        <table>
          <thead><tr><th>#</th><th>التاريخ</th><th style="text-align:center">النوع</th><th style="text-align:center">المرجع</th><th>ملاحظات</th><th style="text-align:center">المبلغ</th></tr></thead>
          <tbody>${payRows}
          <tr style="background:#dcfce7;font-weight:700">
            <td colspan="5" style="text-align:right;padding-left:12px">إجمالي المدفوع</td>
            <td style="text-align:center;color:#15803D;font-size:14px">${fmt(paidTotal)} ج.م</td>
          </tr></tbody>
        </table>
      </div>`;
    }

    return `
    <!-- ── شريط العنوان ── -->
    <div class="doc-title-bar">
      <h2>🚛 كشف حساب مورد</h2>
      <div class="doc-meta">
        ${periodLabel}
      </div>
    </div>

    <!-- ── بيانات المورد ── -->
    <div class="info-cards" style="margin-bottom:6px">
      <div class="info-card">
        <div class="info-card-label">المورد</div>
        <div class="info-card-value">${supplier?.name||'—'}</div>
        ${supplier?.phone?`<div style="font-size:11px;color:#8a7a65;margin-top:3px">📞 ${supplier.phone}</div>`:''}
      </div>
      <div class="info-card">
        <div class="info-card-label">فترة الكشف</div>
        <div class="info-card-value" style="font-size:11px;white-space:nowrap">${periodLabel}</div>
      </div>
      <div class="info-card">
        <div class="info-card-label">عدد الرحلات</div>
        <div class="info-card-value">${receipts.length}</div>
      </div>
      <div class="info-card">
        <div class="info-card-label">إجمالي الكميات</div>
        <div class="info-card-value">${fmt(totalQty)} م³</div>
      </div>
    </div>

    <!-- ── رصيد سابق ── -->
    ${openingBanner}

    <!-- ── ملخص الخامات ── -->
    <div style="margin-bottom:8px">
      <div style="background:#4A90D9;color:#fff;padding:5px 12px;border-radius:6px;margin-bottom:6px;font-size:11px;font-weight:700">📦 ملخص الخامات</div>
      <table>
        <thead><tr><th>الخامة</th><th style="text-align:center">مكان التعتيق</th><th style="text-align:center">إجمالي الكمية</th><th style="text-align:center">السعر</th><th style="text-align:center">الإجمالي</th></tr></thead>
        <tbody>${matRows}
        <tr style="background:#DBEEFF;font-weight:700">
          <td colspan="2">الإجمالي</td>
          <td style="text-align:center">${fmt(totalQty)} م³</td>
          <td style="text-align:center">—</td>
          <td style="text-align:center;color:${color}">${fmt(transpTotal)} ج.م</td>
        </tr></tbody>
      </table>
    </div>

    <!-- ── ملخص الحساب ── -->
    ${summaryCards}

    <!-- ── تفاصيل الإيصالات ── -->
    <div style="margin-top:8px">
      <div style="background:#4A90D9;color:#fff;padding:5px 12px;border-radius:6px;margin-bottom:6px;font-size:11px;font-weight:700">🧾 تفاصيل إيصالات التعتيق</div>
      <table>
        <thead><tr>
          <th style="width:26px;text-align:center">#</th>
          <th style="text-align:center">التاريخ</th>
          <th style="text-align:center">مكان التعتيق</th>
          <th>الخامة</th>
          <th style="text-align:center">بون التعتيق</th>
          <th style="text-align:center">الجرار</th>
          <th style="text-align:center">المقطورة</th>
          ${deductionHeaders}
          <th style="text-align:center">الكمية م³</th>
          <th style="text-align:center">السعر</th>
          <th style="text-align:center">الإجمالي</th>
        </tr></thead>
        <tbody>${detailRows}
        <tr style="background:#DBEEFF;font-weight:700">
          <td colspan="${totalColspan}" style="text-align:right;padding-left:12px">الإجمالي</td>
          <td style="text-align:center">${fmt(totalQty)} م³</td>
          <td style="text-align:center">—</td>
          <td style="text-align:center;color:${color};font-size:13px">${fmt(transpTotal)} ج.م</td>
        </tr></tbody>
      </table>
    </div>

    <!-- ── الدفعات ── -->
    ${paymentsSection}
    `;
  });
}

async function loadSettingsPage() { settingsTab('company',document.getElementById('stab-company')); }

function settingsTab(tab,btn) {
  ['company','users','security','backup'].forEach(t=>{
    document.getElementById('stab-content-'+t).style.display=t===tab?'':'none';
    const el=document.getElementById('stab-'+t);
    el.className=el.className.replace('btn-primary','btn-secondary');
  });
  if (btn) btn.className=btn.className.replace('btn-secondary','btn-primary');
  if (tab==='company') loadCompanyForm();
  if (tab==='users') renderUsersTable();
  if (tab==='security') loadSecurityForm();
}

async function loadCompanyForm() {
  const fields=['name','tax','reg','phone','email','address','website','bank-name','bank-account','bank-holder','footer'];
  for (const f of fields) { const el=document.getElementById('co-'+f); if (el) el.value=await getSetting('company_'+f.replace('-','_'),''); }
  const color=await getSetting('company_print_color','#2563EB');
  const colorEl=document.getElementById('co-print-color');
  if (colorEl) colorEl.value=color;
  const logo=await getSetting('company_logo','');
  if (logo){document.getElementById('company-logo-placeholder').style.display='none';document.getElementById('company-logo-img').src=logo;document.getElementById('company-logo-img').style.display='block';}
  updateSidebarBranding();
}

async function saveCompanySettings() {
  const fields=['name','tax','reg','phone','email','address','website','bank-name','bank-account','bank-holder','footer'];
  for (const f of fields){const el=document.getElementById('co-'+f);if(el)await setSetting('company_'+f.replace('-','_'),el.value);}
  const colorEl=document.getElementById('co-print-color');
  if (colorEl) await setSetting('company_print_color', colorEl.value);
  updateSidebarBranding(); toast('✅ تم حفظ بيانات الشركة');
}

async function previewLogo(event) {
  const file=event.target.files[0]; if (!file) return;
  const reader=new FileReader();
  reader.onload=async e=>{
    const data=e.target.result; await setSetting('company_logo',data);
    document.getElementById('company-logo-placeholder').style.display='none';
    document.getElementById('company-logo-img').src=data;
    document.getElementById('company-logo-img').style.display='block';
    updateSidebarBranding(); toast('✅ تم تحديث اللوجو');
  }; reader.readAsDataURL(file);
}

async function removeLogo() {
  await setSetting('company_logo','');
  document.getElementById('company-logo-placeholder').style.display='flex';
  document.getElementById('company-logo-img').style.display='none';
  document.getElementById('company-logo-img').src='';
  updateSidebarBranding(); toast('تم حذف اللوجو');
}

async function updateSidebarBranding() {
  const name=await getSetting('company_name','نظام توريدات مواد البناء');
  const logo=await getSetting('company_logo','');
  const logoEl=document.querySelector('.sidebar-logo .logo-icon');
  if (logo) logoEl.innerHTML=`<img src="${logo}" style="width:100%;height:100%;object-fit:contain;border-radius:8px">`;
  else logoEl.innerHTML='🏗️';
  document.querySelector('.sidebar-logo h1').textContent=name;
}

async function loadSecurityForm() {
  document.getElementById('sec-login-enabled').value=await getSetting('login_enabled','0');
  document.getElementById('sec-session-timeout').value=await getSetting('session_timeout','0');
}

async function saveSecuritySettings() {
  await setSetting('login_enabled',document.getElementById('sec-login-enabled').value);
  await setSetting('session_timeout',document.getElementById('sec-session-timeout').value);
  toast('✅ تم حفظ إعدادات الأمان');
}

async function changeMyPassword() {
  const cur=document.getElementById('sec-current-pass').value;
  const nw=document.getElementById('sec-new-pass').value;
  const conf=document.getElementById('sec-confirm-pass').value;
  if (!cur||!nw||!conf){toast('يرجى ملء جميع الحقول',true);return;}
  if (nw!==conf){toast('كلمة المرور الجديدة غير متطابقة',true);return;}
  if (nw.length<4){toast('كلمة المرور يجب أن تكون 4 أحرف على الأقل',true);return;}
  const userId=currentUser?.id; if (!userId){toast('يرجى تسجيل الدخول أولاً',true);return;}
  const user=await qOne('app_users',{eq:{id:userId}});
  const curHash=await hashPassword(cur);
  if (!user||user.password_hash!==curHash){toast('كلمة المرور الحالية غير صحيحة',true);return;}
  await upd('app_users',{password_hash:await hashPassword(nw)},{id:userId});
  ['sec-current-pass','sec-new-pass','sec-confirm-pass'].forEach(id=>{document.getElementById(id).value='';});
  toast('✅ تم تغيير كلمة المرور بنجاح');
}

async function renderUsersTable() {
  const users=await q('app_users',{eq:{is_active:true},order:'id'});
  const roleLabels={admin:'مدير النظام',supervisor:'مشرف',data_entry:'مدخل بيانات',accountant:'محاسب',viewer:'مشاهد'};
  document.getElementById('users-tbody').innerHTML=users.map((u,i)=>`<tr>
    <td class="td-muted">${i+1}</td><td><strong>${u.fullname}</strong></td>
    <td class="td-muted">${u.username}</td>
    <td><span class="badge ${u.role==='admin'?'badge-rust':u.role==='supervisor'?'badge-teal':'badge-muted'}">${roleLabels[u.role]||u.role}</span></td>
    <td><span class="badge ${u.status==='active'?'badge-success':'badge-danger'}">${u.status==='active'?'نشط':'معطل'}</span></td>
    <td class="td-muted">${u.last_login||'لم يدخل بعد'}</td>
    <td><button class="btn btn-ghost btn-sm" onclick="openEditUserModal(${u.id})">✏️</button>
    ${u.username!=='admin'?`<button class="btn btn-ghost btn-sm" style="color:var(--danger)" onclick="deleteUser(${u.id})">🗑</button>`:''}</td>
  </tr>`).join('')||'<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--muted)">لا يوجد مستخدمون</td></tr>';
}

function buildPermissionsGrid(selectedPerms) {
  document.getElementById('permissions-grid').innerHTML=ALL_PERMISSIONS.map(p=>`<label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px"><input type="checkbox" id="perm-${p.key}" ${selectedPerms.includes(p.key)?'checked':''} style="width:16px;height:16px;accent-color:var(--rust)">${p.label}</label>`).join('');
}

function getCheckedPermissions() { return ALL_PERMISSIONS.filter(p=>document.getElementById('perm-'+p.key)?.checked).map(p=>p.key); }

function openAddUserModal() {
  document.getElementById('user-id').value='';
  document.getElementById('user-modal-title').textContent='إضافة مستخدم جديد';
  ['user-fullname','user-username','user-password'].forEach(id=>{document.getElementById(id).value='';});
  document.getElementById('user-role').value='data_entry';
  document.getElementById('user-status').value='active';
  document.getElementById('user-pass-field').style.display='';
  buildPermissionsGrid([]); openModal('user-modal');
}

async function openEditUserModal(id) {
  const u=await qOne('app_users',{eq:{id}}); if (!u) return;
  document.getElementById('user-id').value=u.id;
  document.getElementById('user-modal-title').textContent='تعديل بيانات المستخدم';
  document.getElementById('user-fullname').value=u.fullname;
  document.getElementById('user-username').value=u.username;
  document.getElementById('user-password').value='';
  document.getElementById('user-role').value=u.role;
  document.getElementById('user-status').value=u.status;
  document.getElementById('user-pass-field').style.display='';
  const perms=u.permissions?JSON.parse(u.permissions):ROLE_PERMISSIONS[u.role]||[];
  buildPermissionsGrid(perms); openModal('user-modal');
}

async function saveUser() {
  const id=document.getElementById('user-id').value;
  const fullname=document.getElementById('user-fullname').value.trim();
  const username=document.getElementById('user-username').value.trim();
  const pass=document.getElementById('user-password').value;
  const role=document.getElementById('user-role').value;
  const status=document.getElementById('user-status').value;
  const perms=JSON.stringify(getCheckedPermissions());
  if (!fullname||!username){toast('يرجى ملء الاسم واسم المستخدم',true);return;}
  if (id) {
    const data={fullname,username,role,permissions:perms,status};
    if (pass) data.password_hash=await hashPassword(pass);
    await upd('app_users',data,{id:parseInt(id)}); toast('✅ تم تحديث المستخدم');
  } else {
    if (!pass){toast('يرجى إدخال كلمة المرور',true);return;}
    await ins('app_users',{fullname,username,password_hash:await hashPassword(pass),role,permissions:perms,status}); toast('✅ تم إضافة المستخدم');
  }
  closeModal('user-modal'); renderUsersTable();
}

async function deleteUser(id) {
  const u=await qOne('app_users',{eq:{id}});
  if (u?.username==='admin'){toast('لا يمكن حذف المدير الرئيسي',true);return;}
  if (!confirm('حذف هذا المستخدم؟')) return;
  await upd('app_users',{is_active:false,status:'inactive'},{id}); renderUsersTable(); toast('تم الحذف');
}

async function exportDB() {
  const tables=['clients','sites','suppliers','trucks','materials','quarries','loading_receipts','invoices','invoice_items','expenses','payments','quarry_ledger','site_material_prices','app_settings','app_users'];
  const backup={version:2,date:new Date().toISOString(),source:'supabase',tables:{}};
  for (const t of tables){const {data}=await sb.from(t).select('*');backup.tables[t]=data||[];}
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([JSON.stringify(backup,null,2)],{type:'application/json'}));
  a.download='backup_'+today()+'.json'; a.click(); toast('✅ تم تنزيل النسخة الاحتياطية');
}

function exportDBSQL() { toast('تصدير SQL غير متاح مع Supabase — استخدم تنزيل JSON',true); }

async function importDB(event) {
  const file=event.target.files[0]; if (!file) return;
  if (!confirm('⚠️ سيتم استبدال جميع البيانات الحالية. هل أنت متأكد؟')) return;
  const reader=new FileReader();
  reader.onload=async e=>{
    try {
      const backup=JSON.parse(e.target.result);
      if (!backup.tables) throw new Error('ملف غير صالح');
      const order=['clients','suppliers','quarries','materials','sites','trucks','loading_receipts','invoices','invoice_items','expenses','payments','quarry_ledger','site_material_prices','app_users','app_settings'];
      for (const t of order) {
        const rows=backup.tables[t]; if (!rows?.length) continue;
        const chunks=[];
        for (let i=0;i<rows.length;i+=100) chunks.push(rows.slice(i,i+100));
        for (const chunk of chunks){const {error}=await sb.from(t).upsert(chunk);if(error)console.warn(t,error);}
      }
      toast('✅ تم استعادة البيانات بنجاح'); setTimeout(()=>location.reload(),1500);
    } catch(err){toast('❌ خطأ: '+err.message,true);}
  }; reader.readAsText(file);
}

async function resetAllData() {
  if (!confirm('⚠️ تحذير: سيتم حذف جميع البيانات نهائياً. هل أنت متأكد تماماً؟')) return;
  if (!confirm('تأكيد أخير: حذف كل البيانات؟')) return;
  const tables=['invoice_items','payments','quarry_ledger','site_material_prices','loading_receipts','invoices','expenses','trucks','sites','materials','quarries','clients','suppliers'];
  for (const t of tables){await sb.from(t).delete().neq('id',0);}
  toast('تم مسح البيانات. جاري إعادة التحميل...'); setTimeout(()=>location.reload(),1000);
}

// ══════════════════════════════════════════════
// BULK EXCEL IMPORT — ايصالات التعتيق
// ══════════════════════════════════════════════

// ── Parse .xlsx using a minimal ZIP/XML reader ──
async function parseBulkExcel(file) {
  // Use SheetJS from CDN if not already loaded
  if (!window.XLSX) {
    await new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
      s.onload = res; s.onerror = rej;
      document.head.appendChild(s);
    });
  }
  return new Promise((res, rej) => {
    const reader = new FileReader();
    reader.onload = e => {
      try {
        const wb = XLSX.read(e.target.result, { type: 'array', cellDates: true });
        const ws = wb.Sheets[wb.SheetNames[0]];
        // Find the header row (contains 'receipt_number' or 'رقم الإيصال')
        const range = XLSX.utils.decode_range(ws['!ref'] || 'A1:T100');
        let headerRow = 0;
        for (let r = range.s.r; r <= Math.min(range.e.r, 15); r++) {
          for (let c = range.s.c; c <= range.e.c; c++) {
            const cell = ws[XLSX.utils.encode_cell({r, c})];
            if (cell && cell.v && String(cell.v).includes('receipt_number')) {
              headerRow = r; break;
            }
          }
          if (headerRow) break;
        }
        const rows = XLSX.utils.sheet_to_json(ws, { defval: '', header: 1 }).slice(headerRow);
        // Convert to objects using first row as keys
        const keys = rows[0] || [];
        const dataRows = rows.slice(1).map(row => {
          const obj = {};
          keys.forEach((k, i) => { if (k) obj[String(k)] = row[i] !== undefined ? row[i] : ''; });
          return obj;
        });
        res(dataRows);
        return;
      } catch(err) { rej(err); }
    };
    reader.onerror = rej;
    reader.readAsArrayBuffer(file);
  });
}

// ── Normalise a raw row into the fields we need ──
function normRow(raw) {
  // Support both Arabic header names and English field names
  // safe stringify — keeps 0 as '0', only skips null/undefined/''
  const safeStr = v => (v === null || v === undefined || v === '') ? null : String(v).trim();

  const g = (ar, en) => {
    // Exact key match first
    if (raw[ar] !== undefined && raw[ar] !== null && raw[ar] !== '') return String(raw[ar]).trim();
    if (raw[en] !== undefined && raw[en] !== null && raw[en] !== '') return String(raw[en]).trim();
    // Also try numeric 0 explicitly
    if (raw[ar] === 0) return '0';
    if (raw[en] === 0) return '0';
    // Partial key match (header has newline + hint e.g. "الخصم م³\n(deduction)")
    for (const k of Object.keys(raw)) {
      // must match the English field name exactly (more reliable than Arabic partial match)
      const kClean = k.replace(/\n.*/, '').trim(); // strip everything after newline
      if (kClean === ar || k.includes('(' + en + ')') || k.endsWith(en)) {
        const v = raw[k];
        if (v === 0) return '0';
        if (v !== undefined && v !== null && v !== '') return String(v).trim();
      }
    }
    return '';
  };

  // numeric getter — returns actual number, 0 stays 0
  const gNum = (ar, en) => {
    const s = g(ar, en);
    if (s === '' || s === null) return null;
    const n = parseFloat(s);
    return isNaN(n) ? null : n;
  };

  const fmtDate = v => {
    if (!v) return '';
    // JS Date object (from SheetJS cellDates:true)
    if (v instanceof Date) {
      const y = v.getFullYear();
      const m = String(v.getMonth()+1).padStart(2,'0');
      const d = String(v.getDate()).padStart(2,'0');
      return `${y}-${m}-${d}`;
    }
    // Excel serial number
    if (typeof v === 'number') {
      const d = new Date(Math.round((v - 25569) * 86400 * 1000));
      return fmtDate(d);
    }
    const s = String(v).trim();
    // Already YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    // Try parsing other formats
    const parsed = new Date(s);
    if (!isNaN(parsed)) {
      const y = parsed.getFullYear();
      const m = String(parsed.getMonth()+1).padStart(2,'0');
      const d = String(parsed.getDate()).padStart(2,'0');
      return `${y}-${m}-${d}`;
    }
    return s;
  };

  return {
    receipt_number:    g('رقم الإيصال', 'receipt_number') || g('رقم الايصال', 'receipt_number'),
    loading_date:      fmtDate(g('تاريخ التحميل', 'loading_date')),
    entry_date:        fmtDate(g('تاريخ الإدخال', 'entry_date')),
    client_name:       g('اسم العميل', 'client_name'),
    site_name:         g('اسم الموقع', 'site_name'),
    supply_type:       g('نوع التوريد', 'supply_type'),
    material_name:     g('اسم الخامة', 'material_name'),
    tractor_plate:     g('رقم الجرار', 'tractor_plate'),
    trailer_plate:     g('رقم المقطورة', 'trailer_plate'),
    supplier_name:     g('اسم المورد', 'supplier_name'),
    quarry_name:       g('اسم الكسارة', 'quarry_name'),
    gross_cubic:       gNum('الكمية قبل الخصم م³', 'gross_cubic') ?? 0,
    deduction:         gNum('الخصم م³', 'deduction') ?? 0,
    deduction_price:   gNum('سعر متر الخصم', 'deduction_price') ?? 0,
    deduction_reason:  g('سبب الخصم', 'deduction_reason'),
    transport_price:   gNum('سعر النقل/م³', 'transport_price') ?? 0,
    material_price:    gNum('سعر الخامة/م³', 'material_price') ?? 0,
    water_bond_number: g('رقم البون المائي', 'water_bond_number'),
    aging_location:    g('موقع التعتيق', 'aging_location'),
    notes:             g('ملاحظات', 'notes'),
  };
}

// ── Fuzzy similarity: Levenshtein distance normalized ──
function _similarity(a, b) {
  a = a.trim().toLowerCase(); b = b.trim().toLowerCase();
  if (a === b) return 1;
  const la = a.length, lb = b.length;
  if (!la || !lb) return 0;
  const dp = Array.from({length: la+1}, (_,i) => Array.from({length: lb+1}, (_,j) => i ? (j ? 0 : i) : j));
  for (let i=1;i<=la;i++) for (let j=1;j<=lb;j++)
    dp[i][j] = a[i-1]===b[j-1] ? dp[i-1][j-1] : 1+Math.min(dp[i-1][j], dp[i][j-1], dp[i-1][j-1]);
  return 1 - dp[la][lb] / Math.max(la, lb);
}

// Returns close matches (similarity >= threshold) sorted by score
function _fuzzyFind(name, list, threshold=0.72) {
  if (!name) return [];
  return list
    .map(item => ({ item, score: _similarity(name, item.name||'') }))
    .filter(x => x.score >= threshold && x.score < 1)
    .sort((a,b) => b.score - a.score)
    .slice(0, 3);
}

// ── Main entry: file selected ──
async function bulkImportReceipts(event) {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;

  openModal('bulk-import-modal');
  const body = document.getElementById('bulk-import-body');
  const confirmBtn = document.getElementById('bulk-confirm-btn');
  confirmBtn.style.display = 'none';
  body.innerHTML = '<div style="text-align:center;padding:32px;color:var(--muted)">⏳ جاري قراءة الملف...</div>';

  let rawRows;
  try { rawRows = await parseBulkExcel(file); }
  catch(err) { body.innerHTML = `<div style="color:var(--danger);padding:16px">❌ تعذّر قراءة الملف: ${err.message}</div>`; return; }

  // Skip empty rows — a valid row must have a non-empty receipt number
  rawRows = rawRows.filter(r => {
    const n = normRow(r);
    return n.receipt_number !== '' && n.receipt_number !== null && n.receipt_number !== undefined;
  });

  if (!rawRows.length) {
    body.innerHTML = '<div style="color:var(--danger);padding:16px">❌ لم يتم العثور على بيانات في الملف. تأكد أن الملف يحتوي على صفوف بيانات أسفل رأس الجدول.</div>';
    return;
  }

  // Load lookup tables
  const [clients, sites, materials, trucks, quarries] = await Promise.all([
    q('clients', {eq:{is_active:true}}),
    q('sites', {eq:{is_active:true}}),
    q('materials', {eq:{is_active:true}}),
    q('trucks', {eq:{is_active:true}}),
    q('quarries', {eq:{is_active:true}}),
  ]);

  const findId = (arr, nameField, val) => {
    if (!val) return null;
    const v = val.toLowerCase().trim();
    const found = arr.find(x => (x[nameField]||'').toLowerCase().trim() === v);
    return found ? found.id : null;
  };

  const VALID_TYPES = ['transport_only','full_supply','material_only','stone_transport'];
  const results = [];

  // ── Helper: fetch stored price for site+material+type ──
  const priceCache = {};
  async function fetchStoredPrice(site_id, material_id, supply_type, loading_date) {
    if (!site_id || !material_id || !supply_type) return null;
    const key = `${site_id}_${material_id}_${supply_type}`;
    if (priceCache[key] !== undefined) return priceCache[key];
    const { data } = await sb.from('site_material_prices')
      .select('transport_price,material_price')
      .eq('site_id', site_id).eq('material_id', material_id).eq('supply_type', supply_type)
      .lte('effective_date', (loading_date && loading_date.length === 10) ? loading_date : today())
      .order('effective_date', { ascending: false }).limit(1);
    priceCache[key] = data?.[0] || null;
    return priceCache[key];
  }

  for (const raw of rawRows) {
    const r = normRow(raw);
    const errors = [];
    const warnings = [];

    if (!r.receipt_number) errors.push('رقم الإيصال مفقود');
    if (!r.loading_date)   errors.push('تاريخ التحميل مفقود أو غير صحيح');
    if (!r.entry_date)     errors.push('تاريخ الإدخال مفقود أو غير صحيح');
    if (!r.client_name)    errors.push('اسم العميل مفقود');
    if (!r.site_name)      errors.push('اسم الموقع مفقود');
    if (!VALID_TYPES.includes(r.supply_type)) errors.push(`نوع التوريد غير صحيح: "${r.supply_type}"`);
    if (!r.material_name)  errors.push('اسم الخامة مفقود');
    if (!r.tractor_plate)  errors.push('رقم الجرار مفقود');
    if (r.gross_cubic === null || r.gross_cubic === undefined || r.gross_cubic === '') errors.push('الكمية مفقودة — تأكد من الخلية');

    const client_id   = findId(clients, 'name', r.client_name);
    const site_id     = r.site_name ? (() => { const s = sites.find(x => x.name?.toLowerCase().trim() === r.site_name.toLowerCase().trim() && (!client_id || x.client_id === client_id)); return s ? s.id : null; })() : null;
    const material_id = findId(materials, 'name', r.material_name);
    const truck       = r.tractor_plate ? trucks.find(x => (x.tractor_plate||'').toLowerCase().trim() === r.tractor_plate.toLowerCase().trim()) : null;
    const truck_id    = truck ? truck.id : null; // قد يكون null — سيتم إنشاؤه وقت الاستيراد
    const quarry_id   = findId(quarries, 'name', r.quarry_name);

    // ── Fuzzy check: مورد وكسارة ──
    const fuzzyMatches = [];
    if (r.supplier_name) {
      const suppList = (suppliers||[]).map(s=>({id:s.id,name:s.name}));
      const exactS = suppList.find(s=>s.name.trim().toLowerCase()===r.supplier_name.trim().toLowerCase());
      if (!exactS) {
        const close = _fuzzyFind(r.supplier_name, suppList);
        if (close.length) fuzzyMatches.push({type:'supplier', inputName:r.supplier_name, matches:close});
      }
    }
    if (r.quarry_name && !quarry_id) {
      const qList = (quarries||[]).map(q=>({id:q.id,name:q.name}));
      const close = _fuzzyFind(r.quarry_name, qList);
      if (close.length) fuzzyMatches.push({type:'quarry', inputName:r.quarry_name, matches:close});
    }

    if (r.client_name && !client_id)     errors.push(`العميل "${r.client_name}" غير موجود في النظام`);
    if (r.site_name && !site_id)         errors.push(`الموقع "${r.site_name}" غير موجود في النظام`);
    if (r.material_name && !material_id) errors.push(`الخامة "${r.material_name}" غير موجودة في النظام`);
    // الجرار: لا يُسبب خطأ — سيُنشأ تلقائياً لو مش موجود
    if (!r.tractor_plate) errors.push('رقم الجرار مفقود');

    // تحذير للكمية صفر (مش خطأ — سيُرفع كـ "تحت التكعيب")
    if (r.gross_cubic === 0 && !errors.length) {
      warnings.push('الكمية صفر — سيُحفظ كإيصال تحت التكعيب ⏳');
    }

    // ── Auto-fetch price if not provided in the sheet ──
    let transport_price = r.transport_price;
    let material_price  = r.material_price;
    let priceSource     = 'من الملف';

    if (!errors.length && site_id && material_id) {
      const stored = await fetchStoredPrice(site_id, material_id, r.supply_type, r.loading_date);
      if (stored) {
        if (!transport_price) { transport_price = stored.transport_price || 0; priceSource = 'من أسعار الموقع ✨'; }
        if (!material_price)  { material_price  = stored.material_price  || 0; }
      } else if (!transport_price && !material_price) {
        warnings.push('لا يوجد سعر مسجل لهذا الموقع/الخامة — تم حفظ السعر بصفر، راجعه بعد الاستيراد');
      }
    }

    results.push({ r, errors, warnings, fuzzyMatches, client_id, site_id, material_id, truck_id, quarry_id, transport_price, material_price, priceSource });
  }

  const valid   = results.filter(x => x.errors.length === 0);
  const invalid = results.filter(x => x.errors.length > 0);

  // Build preview table
  // ── كشف المكررات قبل عرض المعاينة ──
  const dupCheckResults = await Promise.all(valid.map(async x => {
    if (!x.site_id) return null;
    const { data } = await sb.from('loading_receipts')
      .select('id,gross_cubic,loading_date,transport_price')
      .eq('receipt_number', x.r.receipt_number)
      .eq('site_id', x.site_id)
      .eq('is_active', true)
      .limit(1);
    return (data && data.length > 0) ? data[0] : null;
  }));

  // أضف isDup و existingRec لكل صف
  valid.forEach((x, i) => {
    x.isDup = !!dupCheckResults[i];
    x.existingRec = dupCheckResults[i] || null;
    x.dupAction = x.isDup ? 'skip' : 'insert'; // الافتراضي للمكررات = إلغاء
  });

  const dupCount = valid.filter(x => x.isDup).length;

  let html = `
    <div style="display:flex;gap:14px;margin-bottom:16px;flex-wrap:wrap">
      <div style="background:#DCFCE7;border:1.5px solid #16A34A;border-radius:8px;padding:12px 20px;text-align:center;flex:1;min-width:120px">
        <div style="font-size:22px;font-weight:800;color:#15803D">${valid.length}</div>
        <div style="font-size:12px;color:#166534">صف جاهز للاستيراد</div>
      </div>
      <div style="background:#FEE2E2;border:1.5px solid #DC2626;border-radius:8px;padding:12px 20px;text-align:center;flex:1;min-width:120px">
        <div style="font-size:22px;font-weight:800;color:#DC2626">${invalid.length}</div>
        <div style="font-size:12px;color:#7F1D1D">صف يحتوي أخطاء</div>
      </div>
      ${dupCount > 0 ? `<div style="background:#FFF7ED;border:1.5px solid #F97316;border-radius:8px;padding:12px 20px;text-align:center;flex:1;min-width:120px">
        <div style="font-size:22px;font-weight:800;color:#EA580C">${dupCount}</div>
        <div style="font-size:12px;color:#9A3412">إيصال مكرر</div>
      </div>` : ''}
      <div style="background:var(--sand);border:1.5px solid var(--sand-d);border-radius:8px;padding:12px 20px;text-align:center;flex:1;min-width:120px">
        <div style="font-size:22px;font-weight:800;color:var(--earth)">${results.length}</div>
        <div style="font-size:12px;color:var(--muted)">إجمالي الصفوف</div>
      </div>
    </div>`;

  if (invalid.length) {
    html += `<div style="background:#FEF2F2;border:1.5px solid #FECACA;border-radius:8px;padding:14px;margin-bottom:16px">
      <div style="font-weight:700;color:var(--danger);margin-bottom:8px">⚠️ الصفوف التالية تحتوي أخطاء وسيتم تجاهلها:</div>
      ${invalid.map((x) => `<div style="font-size:12px;padding:6px 0;border-bottom:1px dashed #FECACA">
        <strong>${x.r.receipt_number || 'صف بدون رقم'}</strong> — ${x.errors.join(' | ')}
      </div>`).join('')}
    </div>`;
  }

  // جمع كل fuzzy matches من الصفوف الصحيحة
  const allFuzzy = {}; // key = "type||inputName" => {type, inputName, matches, rows:[receipt_numbers]}
  [...valid, ...invalid].forEach(x => {
    (x.fuzzyMatches||[]).forEach(fm => {
      const key = fm.type+'||'+fm.inputName;
      if (!allFuzzy[key]) allFuzzy[key] = {...fm, rows:[]};
      allFuzzy[key].rows.push(x.r.receipt_number);
    });
  });
  const fuzzyKeys = Object.keys(allFuzzy);
  const typeLabel = {supplier:'مورد', quarry:'كسارة / محجر'};

  if (fuzzyKeys.length > 0) {
    html += `<div style="background:#FEF9EC;border:1.5px solid #F59E0B;border-radius:8px;padding:14px;margin-bottom:16px">
      <div style="font-weight:700;color:#92400E;margin-bottom:10px">⚠️ أسماء قريبة — قد تكون نفس ${fuzzyKeys.length > 1 ? 'الموردين/الكسارات' : (typeLabel[allFuzzy[fuzzyKeys[0]].type]||'السجل')}:</div>
      ${fuzzyKeys.map(key => {
        const fm = allFuzzy[key];
        const label = typeLabel[fm.type] || fm.type;
        return `<div style="background:#fff;border:1px solid #FDE68A;border-radius:8px;padding:10px 14px;margin-bottom:8px">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap">
            <span style="font-size:11px;background:#FDE68A;color:#92400E;padding:2px 7px;border-radius:6px;font-weight:700">${label}</span>
            <strong style="color:#B45309">"${fm.inputName}"</strong>
            <span style="font-size:11px;color:var(--muted)">في إيصالات: ${fm.rows.slice(0,5).join(', ')}${fm.rows.length>5?` +${fm.rows.length-5}`:''}  </span>
          </div>
          <div style="font-size:12px;color:#78350F;margin-bottom:8px">هل تقصد أحد هؤلاء الموجودين في النظام؟</div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
            ${fm.matches.map(m => `<label style="display:flex;align-items:center;gap:5px;cursor:pointer;font-size:12px;font-weight:600;background:#FEF3C7;padding:4px 10px;border-radius:6px;border:1px solid #FDE68A">
              <input type="radio" name="fuzzy_${fm.type}_${fm.inputName.replace(/\s/g,'_')}" value="${m.item.id}" style="accent-color:#D97706" onchange="window._fuzzyChoice_${fm.type}_${fm.inputName.replace(/\s/g,'_')}=${m.item.id}">
              ${m.item.name} <span style="color:var(--muted);font-size:10px">(${Math.round(m.score*100)}% تشابه)</span>
            </label>`).join('')}
            <label style="display:flex;align-items:center;gap:5px;cursor:pointer;font-size:12px;font-weight:600;background:#F0FFF4;padding:4px 10px;border-radius:6px;border:1px solid #BBF7D0">
              <input type="radio" name="fuzzy_${fm.type}_${fm.inputName.replace(/\s/g,'_')}" value="new" checked style="accent-color:#16A34A" onchange="window._fuzzyChoice_${fm.type}_${fm.inputName.replace(/\s/g,'_')}='new'">
              ➕ أنشئ جديد باسم "${fm.inputName}"
            </label>
          </div>
        </div>`;
      }).join('')}
    </div>`;
  }

  if (dupCount > 0) {
    html += `<div style="background:#FFF7ED;border:1.5px solid #FED7AA;border-radius:8px;padding:14px;margin-bottom:16px">
      <div style="font-weight:700;color:#C2410C;margin-bottom:10px">🔁 إيصالات مكررة — اختر ماذا تفعل بكل واحد:</div>
      ${valid.filter(x=>x.isDup).map(x => {
        const ex = x.existingRec;
        return `<div style="background:#fff;border:1px solid #FED7AA;border-radius:8px;padding:10px 14px;margin-bottom:8px">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap">
            <strong style="color:var(--earth)">${x.r.receipt_number}</strong>
            <span style="font-size:11px;color:var(--muted)">📍 ${x.r.site_name} | 📅 ${x.r.loading_date} | 🪨 ${x.r.material_name}</span>
          </div>
          <div style="font-size:11px;color:#92400E;background:#FEF3C7;padding:6px 10px;border-radius:6px;margin-bottom:8px">
            📋 الموجود حالياً: كمية ${ex.gross_cubic} م³ | سعر ${ex.transport_price} ج | تاريخ ${ex.loading_date}
          </div>
          <div style="display:flex;gap:16px;flex-wrap:wrap">
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;font-weight:600">
              <input type="radio" name="dup_${x.r.receipt_number}_${x.site_id}" value="skip" checked onchange="window._dupAction_${x.r.receipt_number}_${x.site_id}='skip'" style="accent-color:#6B7280">
              <span style="color:#6B7280">❌ إلغاء (تجاهل)</span>
            </label>
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;font-weight:600">
              <input type="radio" name="dup_${x.r.receipt_number}_${x.site_id}" value="insert" onchange="window._dupAction_${x.r.receipt_number}_${x.site_id}='insert'" style="accent-color:var(--teal)">
              <span style="color:var(--teal)">➕ حفظ كإيصال جديد</span>
            </label>
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;font-weight:600">
              <input type="radio" name="dup_${x.r.receipt_number}_${x.site_id}" value="update" onchange="window._dupAction_${x.r.receipt_number}_${x.site_id}='update'" style="accent-color:var(--success)">
              <span style="color:var(--success)">✏️ تحديث الموجود</span>
            </label>
          </div>
        </div>`;
      }).join('')}
    </div>`;
  }

  if (valid.length) {
    html += `<div style="font-weight:600;font-size:13px;color:var(--earth);margin-bottom:8px">✅ الصفوف الجاهزة للاستيراد:</div>
    <div style="overflow-x:auto;max-height:320px;overflow-y:auto">
    <table style="width:100%;border-collapse:collapse;font-size:12px">
      <thead>
        <tr style="background:var(--sand);position:sticky;top:0">
          <th style="padding:7px 10px;text-align:right;border:1px solid var(--sand-d)">#</th>
          <th style="padding:7px 10px;text-align:right;border:1px solid var(--sand-d)">رقم الإيصال</th>
          <th style="padding:7px 10px;text-align:right;border:1px solid var(--sand-d)">تاريخ التحميل</th>
          <th style="padding:7px 10px;text-align:right;border:1px solid var(--sand-d)">العميل</th>
          <th style="padding:7px 10px;text-align:right;border:1px solid var(--sand-d)">الموقع</th>
          <th style="padding:7px 10px;text-align:right;border:1px solid var(--sand-d)">نوع التوريد</th>
          <th style="padding:7px 10px;text-align:right;border:1px solid var(--sand-d)">الخامة</th>
          <th style="padding:7px 10px;text-align:right;border:1px solid var(--sand-d)">الجرار</th>
          <th style="padding:7px 10px;text-align:right;border:1px solid var(--sand-d)">الكمية م³</th>
          <th style="padding:7px 10px;text-align:right;border:1px solid var(--sand-d)">سعر النقل</th>
          <th style="padding:7px 10px;text-align:right;border:1px solid var(--sand-d)">مصدر السعر</th>
        </tr>
      </thead>
      <tbody>
        ${valid.map((x, i) => `<tr style="background:${x.isDup?'#FFF7ED':i%2===0?'#f8fffb':'#FFFFFF'}">
          <td style="padding:6px 10px;border:1px solid var(--sand-d);color:var(--muted)">${i+1}</td>
          <td style="padding:6px 10px;border:1px solid var(--sand-d);font-weight:600">${x.r.receipt_number}${x.isDup?` <span style="font-size:10px;background:#FED7AA;color:#C2410C;padding:1px 5px;border-radius:6px">مكرر</span>`:''}</td>
          <td style="padding:6px 10px;border:1px solid var(--sand-d)">${x.r.loading_date}</td>
          <td style="padding:6px 10px;border:1px solid var(--sand-d)">${x.r.client_name}</td>
          <td style="padding:6px 10px;border:1px solid var(--sand-d)">${x.r.site_name}</td>
          <td style="padding:6px 10px;border:1px solid var(--sand-d)"><span class="badge ${supplyBadge(x.r.supply_type)}">${supplyLabel(x.r.supply_type)}</span></td>
          <td style="padding:6px 10px;border:1px solid var(--sand-d)">${x.r.material_name}</td>
          <td style="padding:6px 10px;border:1px solid var(--sand-d)">${x.r.tractor_plate}${!x.truck_id ? ' <span style="font-size:10px;color:var(--teal);font-weight:600">(جديد)</span>' : ''}</td>
          <td style="padding:6px 10px;border:1px solid var(--sand-d);font-weight:600;color:var(--teal)">${x.r.gross_cubic}</td>
          <td style="padding:6px 10px;border:1px solid var(--sand-d);font-weight:600;color:var(--success)">${x.transport_price || 0}</td>
          <td style="padding:6px 10px;border:1px solid var(--sand-d);font-size:11px">${x.warnings.length?`<span style='color:#d97706' title='${x.warnings.join(" | ")}'>⚠️ ${x.warnings.join(' | ')}</span>`:`<span style='color:${x.priceSource.includes('✨')?'var(--teal)':'var(--muted)'}'>${x.priceSource}</span>`}</td>
        </tr>`).join('')}
      </tbody>
    </table></div>`;
    confirmBtn.style.display = '';
    window._bulkImportRows = valid;
  } else {
    window._bulkImportRows = [];
  }

  body.innerHTML = html;
}

async function bulkConfirmImport() {
  const rows = window._bulkImportRows || [];
  if (!rows.length) return;

  const btn = document.getElementById('bulk-confirm-btn');
  btn.disabled = true;
  btn.textContent = '⏳ جاري الاستيراد...';

  let successCount = 0, failCount = 0, skipCount = 0, updateCount = 0;
  for (const { r, client_id, site_id, material_id, truck_id, quarry_id, transport_price, material_price, isDup, existingRec } of rows) {
    // اقرأ اختيار المستخدم للمكررات من الـ radio buttons
    let dupAction = 'insert';
    if (isDup) {
      const radioKey = `_dupAction_${r.receipt_number}_${site_id}`;
      const selected = document.querySelector(`input[name="dup_${r.receipt_number}_${site_id}"]:checked`);
      dupAction = (selected ? selected.value : null) || window[radioKey] || 'skip';
    }

    if (isDup && dupAction === 'skip') { skipCount++; continue; }

    try {
      // ── حل المورد — مع مراعاة اختيار fuzzy match ──
      let resolvedSupplierId = null;
      if (r.supplier_name) {
        const supplierNameClean = r.supplier_name.trim();
        const fuzzyKey = `_fuzzyChoice_supplier_${supplierNameClean.replace(/\s/g,'_')}`;
        const fuzzyChoice = window[fuzzyKey];

        if (fuzzyChoice && fuzzyChoice !== 'new') {
          // المستخدم اختار مورد موجود
          resolvedSupplierId = parseInt(fuzzyChoice);
        } else {
          // بحث بالاسم بالضبط
          const { data: existSupp } = await sb.from('suppliers')
            .select('id,name').eq('is_active', true).ilike('name', supplierNameClean).limit(10);
          const exactMatch = (existSupp || []).find(s =>
            s.name.trim().toLowerCase() === supplierNameClean.toLowerCase()
          );
          if (exactMatch) {
            resolvedSupplierId = exactMatch.id;
          } else if (!fuzzyChoice || fuzzyChoice === 'new') {
            // تحقق من المحذوفين
            const { data: inactiveSupp } = await sb.from('suppliers')
              .select('id,name').eq('is_active', false).ilike('name', supplierNameClean).limit(10);
            const inactiveMatch = (inactiveSupp || []).find(s =>
              s.name.trim().toLowerCase() === supplierNameClean.toLowerCase()
            );
            if (inactiveMatch) {
              await sb.from('suppliers').update({ is_active: true }).eq('id', inactiveMatch.id);
              resolvedSupplierId = inactiveMatch.id;
            } else {
              const newSupp = await ins('suppliers', { name: supplierNameClean, is_active: true });
              if (newSupp) resolvedSupplierId = newSupp.id;
            }
          }
        }
      }

      // ── إنشاء السيارة تلقائياً لو مش موجودة أو تحديث المورد لو ناقص ──
      let resolvedTruckId = truck_id;
      if (!resolvedTruckId && r.tractor_plate) {
        const { data: existTruck } = await sb.from('trucks')
          .select('id,supplier_id').ilike('tractor_plate', r.tractor_plate.trim()).limit(1);
        if (existTruck && existTruck.length > 0) {
          resolvedTruckId = existTruck[0].id;
          // لو السيارة موجودة بدون مورد وعندنا مورد من الإكسل — نحدّثه
          if (!existTruck[0].supplier_id && resolvedSupplierId) {
            await sb.from('trucks').update({ supplier_id: resolvedSupplierId }).eq('id', resolvedTruckId);
          }
        } else {
          const truckData = { tractor_plate: r.tractor_plate.trim(), is_active: true };
          if (r.trailer_plate) truckData.trailer_plate = r.trailer_plate.trim();
          if (resolvedSupplierId) truckData.supplier_id = resolvedSupplierId;
          const newTruck = await ins('trucks', truckData);
          if (newTruck) resolvedTruckId = newTruck.id;
        }
      }

      // ── حل المحجر/الكسارة مع مراعاة fuzzy choice ──
      let resolvedQuarryId = quarry_id || null;
      if (r.quarry_name && !resolvedQuarryId) {
        const quarryNameClean = r.quarry_name.trim();
        const fuzzyKeyQ = `_fuzzyChoice_quarry_${quarryNameClean.replace(/\s/g,'_')}`;
        const fuzzyChoiceQ = window[fuzzyKeyQ];
        if (fuzzyChoiceQ && fuzzyChoiceQ !== 'new') {
          resolvedQuarryId = parseInt(fuzzyChoiceQ);
        } else {
          // بحث بالاسم بالضبط
          const { data: existQ } = await sb.from('quarries')
            .select('id,name').eq('is_active', true).ilike('name', quarryNameClean).limit(10);
          const exactQ = (existQ||[]).find(q => q.name.trim().toLowerCase() === quarryNameClean.toLowerCase());
          if (exactQ) {
            resolvedQuarryId = exactQ.id;
          } else if (!fuzzyChoiceQ || fuzzyChoiceQ === 'new') {
            const newQ = await ins('quarries', { name: quarryNameClean, is_active: true });
            if (newQ) resolvedQuarryId = newQ.id;
          }
        }
      }

      // ── التعامل مع المكررات حسب اختيار المستخدم ──
      if (isDup && existingRec) {
        if (dupAction === 'update') {
          // تحديث الإيصال الموجود بالبيانات الجديدة
          const updateData = {
            loading_date:      r.loading_date,
            entry_date:        r.entry_date,
            truck_id:          resolvedTruckId,
            material_id,
            quarry_id:         resolvedQuarryId,
            supply_type:       r.supply_type,
            water_bond_number: r.water_bond_number || null,
            aging_location:    r.aging_location || null,
            gross_cubic:       r.gross_cubic ?? 0,
            deduction:         r.deduction ?? 0,
            deduction_price:   r.deduction_price ?? 0,
            deduction_reason:  r.deduction_reason || null,
            transport_price:   transport_price ?? 0,
            material_price:    material_price  ?? 0,
            notes:             r.notes || null,
          };
          await sb.from('loading_receipts').update(updateData).eq('id', existingRec.id);
          updateCount++;
          continue;
        }
        // dupAction === 'insert' → سيستمر للإدراج كإيصال جديد (رقم الإيصال ممكن يتكرر — مقبول)
      } else if (!isDup) {
        // فحص التكرار للإيصالات الجديدة (soft-deleted)
        const { data: dupCheck } = await sb.from('loading_receipts')
          .select('id,is_active').eq('receipt_number', r.receipt_number).eq('site_id', site_id);
        if (dupCheck && dupCheck.length > 0 && !dupCheck[0].is_active) {
          await sb.from('loading_receipts').delete().eq('id', dupCheck[0].id);
        }
      }

      const data = {
        receipt_number:    r.receipt_number,
        loading_date:      r.loading_date,
        entry_date:        r.entry_date,
        client_id,
        site_id,
        truck_id: resolvedTruckId,
        material_id,
        quarry_id:         resolvedQuarryId,
        supply_type:       r.supply_type,
        water_bond_number: r.water_bond_number || null,
        aging_location:    r.aging_location || null,
        gross_cubic:       r.gross_cubic ?? 0,
        deduction:         r.deduction ?? 0,
        deduction_price:   r.deduction_price ?? 0,
        deduction_reason:  r.deduction_reason || null,
        transport_price:   transport_price ?? 0,
        material_price:    material_price  ?? 0,
        notes:             r.notes || null,
      };
      const row = await ins('loading_receipts', data);
      if (row && data.supply_type === 'material_only' && data.quarry_id) {
        const net = data.gross_cubic - data.deduction;
        await ins('quarry_ledger', { quarry_id: data.quarry_id, material_id: data.material_id, receipt_id: row.id, quantity: net, unit_price: data.material_price, entry_date: data.entry_date });
      }
      successCount++;
    } catch(err) {
      failCount++;
      console.warn('Bulk insert failed for', r.receipt_number, err);
    }
  }

  const body = document.getElementById('bulk-import-body');
  body.innerHTML = `<div style="text-align:center;padding:32px">
    <div style="font-size:48px;margin-bottom:12px">${failCount === 0 ? '✅' : '⚠️'}</div>
    <div style="font-size:18px;font-weight:700;color:var(--earth);margin-bottom:8px">اكتمل الاستيراد</div>
    <div style="font-size:14px;color:var(--success);margin-bottom:6px">✅ تم استيراد ${successCount} إيصال جديد بنجاح</div>
    ${updateCount ? `<div style="font-size:14px;color:var(--teal);margin-bottom:6px">✏️ تم تحديث ${updateCount} إيصال موجود</div>` : ''}
    ${skipCount ? `<div style="font-size:14px;color:var(--gold);margin-bottom:6px">⏭️ تم تجاهل ${skipCount} إيصال مكرر</div>` : ''}
    ${failCount ? `<div style="font-size:14px;color:var(--danger)">❌ فشل ${failCount} إيصال — تحقق من الـ console</div>` : ''}
  </div>`;
  btn.style.display = 'none';
  window._bulkImportRows = [];
  if (successCount > 0) renderReceipts();
}


// ══════════════════════════════════════════════
// INCOMPLETE RECEIPTS MODAL
// ══════════════════════════════════════════════

let _incFilterMode = 'all';

function openIncompleteReceiptsModal() {
  _incFilterMode = 'all';
  openModal('incomplete-receipts-modal');
  renderIncompleteList();
}

function filterIncomplete(mode) {
  _incFilterMode = mode;
  // تحديث أزرار الفلتر
  ['all','zero','price'].forEach(m => {
    const btn = document.getElementById('inc-filter-' + m);
    if (!btn) return;
    btn.className = btn.className.replace('btn-primary','btn-secondary').replace('btn-secondary','btn-secondary');
    if (m === mode) btn.className = btn.className.replace('btn-secondary','btn-primary');
  });
  renderIncompleteList();
}

function renderIncompleteList() {
  const listEl = document.getElementById('incomplete-receipts-list');
  const countEl = document.getElementById('inc-modal-count');
  if (!listEl) return;

  const allRows = window._incompleteRows || [];

  // فلتر حسب النوع
  let filtered = allRows;
  if (_incFilterMode === 'zero')  filtered = allRows.filter(r => (r.gross_cubic||0) === 0 || r.is_pending_cubic);
  if (_incFilterMode === 'price') filtered = allRows.filter(r => (r.transport_price||0)===0 && (r.material_price||0)===0);

  if (countEl) countEl.textContent = `${filtered.length} إيصال`;

  if (!filtered.length) {
    listEl.innerHTML = `<div style="text-align:center;padding:48px;color:var(--success)">
      <div style="font-size:48px;margin-bottom:12px">✅</div>
      <div style="font-size:16px;font-weight:700;color:var(--earth)">لا يوجد إيصالات ناقصة</div>
      <div style="font-size:13px;color:var(--muted);margin-top:6px">جميع الإيصالات مكتملة في الفترة المحددة</div>
    </div>`;
    return;
  }

  listEl.innerHTML = filtered.map(r => {
    const zeroCubic = (r.gross_cubic||0) === 0;
    const pendingCubic = !!r.is_pending_cubic;
    const zeroPrice = (r.transport_price||0)===0 && (r.material_price||0)===0;
    const supplierName = r.trucks?.suppliers?.name || null;
    const tags = [];
    if (zeroCubic) tags.push(`<span style="background:#FEE2E2;color:#DC2626;font-size:10px;font-weight:700;padding:2px 7px;border-radius:10px">🔢 تحت التكعيب</span>`);
    else if (pendingCubic) tags.push(`<span style="background:#fff7ed;color:#c2410c;font-size:10px;font-weight:700;padding:2px 7px;border-radius:10px">⏳ كمية مؤقتة</span>`);
    if (zeroPrice) tags.push(`<span style="background:#FEF3C7;color:#B45309;font-size:10px;font-weight:700;padding:2px 7px;border-radius:10px">💲 بدون سعر</span>`);

    return `<div style="background:var(--white);border:1.5px solid var(--sand-d);border-radius:10px;padding:12px 16px;margin-bottom:10px;display:flex;align-items:center;gap:12px;flex-wrap:wrap">
      <!-- معلومات الإيصال -->
      <div style="flex:1;min-width:200px">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:5px;flex-wrap:wrap">
          <strong style="font-size:14px;color:var(--earth)">${r.receipt_number}</strong>
          <span class="badge ${supplyBadge(r.supply_type)}">${supplyLabel(r.supply_type)}</span>
          ${tags.join('')}
        </div>
        <div style="font-size:12px;color:var(--muted);display:flex;gap:12px;flex-wrap:wrap">
          <span>👤 ${r.clients?.name || '—'}</span>
          <span>📍 ${r.sites?.name || '—'}</span>
          <span>🪨 ${r.materials?.name || '—'}</span>
          <span>📅 ${r.loading_date || '—'}</span>
          ${r.trucks?.tractor_plate ? `<span style="background:#EFF6FF;color:#1D4ED8;font-weight:700;padding:1px 8px;border-radius:8px;border:1px solid #BFDBFE">🚛 ${r.trucks.tractor_plate}${r.trucks.trailer_plate ? ' / ' + r.trucks.trailer_plate : ''}</span>` : ''}
          ${supplierName ? `<span style="color:var(--teal);font-weight:600">👤 ${supplierName}</span>` : ''}
        </div>
        <div style="font-size:12px;color:var(--stone-d);margin-top:4px;display:flex;gap:16px;flex-wrap:wrap">
          <span>كمية: <strong style="color:${zeroCubic?'var(--danger)':pendingCubic?'#f97316':'var(--ink)'}">${r.gross_cubic||0} م³${pendingCubic&&!zeroCubic?' ⏳':''}</strong></span>
          <span>نقل: <strong style="color:${(r.transport_price||0)===0?'var(--gold)':'var(--ink)'}">${r.transport_price||0} ج</strong></span>
          <span>حجر: <strong style="color:${(r.material_price||0)===0&&r.supply_type!=='transport_only'?'var(--gold)':'var(--ink)'}">${r.material_price||0} ج</strong></span>
        </div>
      </div>
      <!-- زر التعديل -->
      <button class="btn btn-primary btn-sm" style="flex-shrink:0"
        onclick="closeModal('incomplete-receipts-modal'); navigate('receipts'); setTimeout(()=>editReceipt(${r.id}),400)">
        ✏️ تعديل
      </button>
    </div>`;
  }).join('');
}

function toggleSidebar() {
  const sidebar  = document.getElementById('sidebar');
  const overlay  = document.getElementById('sidebar-overlay');
  const isOpen   = sidebar.classList.contains('mobile-open');
  if (isOpen) { closeSidebar(); }
  else {
    sidebar.classList.add('mobile-open');
    overlay.style.display = 'block';
    document.body.style.overflow = 'hidden';
  }
}

function closeSidebar() {
  document.getElementById('sidebar').classList.remove('mobile-open');
  document.getElementById('sidebar-overlay').style.display = 'none';
  document.body.style.overflow = '';
}

// ── Swipe to open/close sidebar on touch devices ──
(function() {
  let startX = 0, startY = 0;
  const THRESHOLD = 60, VERT_MAX = 80;

  document.addEventListener('touchstart', e => {
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
  }, { passive: true });

  document.addEventListener('touchend', e => {
    const dx = e.changedTouches[0].clientX - startX;
    const dy = Math.abs(e.changedTouches[0].clientY - startY);
    if (dy > VERT_MAX) return; // mostly vertical swipe, ignore
    const sidebar = document.getElementById('sidebar');
    const isOpen  = sidebar.classList.contains('mobile-open');
    // RTL: swipe right (dx > 0) from left edge → open; swipe left (dx < 0) when open → close
    if (!isOpen && startX < 30 && dx > THRESHOLD) { toggleSidebar(); }
    if (isOpen  && dx < -THRESHOLD)               { closeSidebar();  }
  }, { passive: true });
})();

// Close sidebar when nav item clicked on mobile
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.nav-item').forEach(item => {
    item.addEventListener('click', () => {
      if (window.innerWidth <= 768) closeSidebar();
    });
  });
  document.getElementById('expense-date').value = today();
  // Set default dashboard period to current month
  const t = today();
  const fromEl = document.getElementById('dash-from');
  const toEl   = document.getElementById('dash-to');
  if (fromEl) fromEl.value = t.substring(0,7)+'-01';
  if (toEl)   toEl.value   = t;
  initDB();
});

// ══════════════════════════════════════════════
// AUTO-REFRESH ON PAGE RETURN (visibilitychange)
// ══════════════════════════════════════════════
function _refreshCurrentPage() {
  const page = _currentPage;
  if (!page) return;
  if (page === 'dashboard') refreshDashboard();
  else if (page === 'receipts')         { loadAllDropdowns(); renderReceipts(); }
  else if (page === 'clients')          { loadAllDropdowns(); renderClients(); }
  else if (page === 'sites')            { loadAllDropdowns(); renderSites(); }
  else if (page === 'suppliers')        { loadAllDropdowns(); renderSuppliers(); }
  else if (page === 'trucks')           { loadAllDropdowns(); renderTrucks(); }
  else if (page === 'materials')        { loadAllDropdowns(); renderMaterials(); }
  else if (page === 'quarries')         { loadAllDropdowns(); renderQuarries(); }
  else if (page === 'invoices')         { loadAllDropdowns(); renderInvoices(); }
  else if (page === 'quarry-ledger')    { loadAllDropdowns(); renderQuarryLedger(); }
  else if (page === 'expenses')         { loadAllDropdowns(); renderExpenses(); }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) _refreshCurrentPage();
});

window.addEventListener('focus', () => {
  _refreshCurrentPage();
});

// ══════════════════════════════════════════════
// BULK SELECT & DELETE
// ══════════════════════════════════════════════
let _bulkSelectMode = false;

function toggleBulkSelectMode() {
  _bulkSelectMode = !_bulkSelectMode;
  const cbs       = document.querySelectorAll('.bulk-select-cb');
  const selectBtn = document.getElementById('bulk-select-btn');
  const editBtn   = document.getElementById('bulk-edit-btn');
  const deleteBtn = document.getElementById('bulk-delete-btn');
  const cancelBtn = document.getElementById('bulk-cancel-btn');
  if (_bulkSelectMode) {
    cbs.forEach(cb => { cb.style.display = 'inline-block'; cb.checked = false; });
    selectBtn.style.display = 'none';
    editBtn.style.display   = '';
    deleteBtn.style.display = '';
    cancelBtn.style.display = '';
    updateBulkCount();
  } else {
    cbs.forEach(cb => { cb.style.display = 'none'; cb.checked = false; });
    selectBtn.style.display = '';
    editBtn.style.display   = 'none';
    deleteBtn.style.display = 'none';
    cancelBtn.style.display = 'none';
    document.getElementById('bulk-selected-count').textContent = '0';
    document.getElementById('bulk-edit-count').textContent = '0';
  }
}

function updateBulkCount() {
  const count = document.querySelectorAll('.bulk-select-cb:checked').length;
  document.getElementById('bulk-selected-count').textContent = count;
  document.getElementById('bulk-edit-count').textContent = count;
}

function toggleBEField(field) {
  const chk = document.getElementById('be-chk-'+field);
  const el  = document.getElementById('be-'+field);
  if (!el) return;
  el.disabled = !chk.checked;
  el.style.opacity = chk.checked ? '1' : '.4';
}

async function openBulkEditModal() {
  const checked = document.querySelectorAll('.bulk-select-cb:checked');
  if (!checked.length) { toast('لم تحدد أي إيصال', true); return; }

  // reset all checkboxes and fields
  ['entry-date','loading-date','supplier','quarry','material','supply-type','transport-price','material-price','notes'].forEach(f => {
    const chk = document.getElementById('be-chk-'+f);
    const el  = document.getElementById('be-'+f);
    if (chk) chk.checked = false;
    if (el)  { el.disabled = true; el.style.opacity = '.4'; if(el.tagName==='INPUT'||el.tagName==='TEXTAREA') el.value=''; else el.selectedIndex=0; }
  });

  // populate supplier dropdown
  const supSel = document.getElementById('be-supplier');
  supSel.innerHTML = '<option value="">-- اختر --</option>' +
    (_cache.suppliers||[]).map(s=>`<option value="${s.id}">${s.name}</option>`).join('');

  // populate quarry dropdown
  const qSel = document.getElementById('be-quarry');
  const {data:quarries} = await sb.from('quarries').select('id,name').eq('is_active',true).order('name');
  qSel.innerHTML = '<option value="">-- اختر --</option>' +
    (quarries||[]).map(q=>`<option value="${q.id}">${q.name}</option>`).join('');

  // populate material dropdown
  const mSel = document.getElementById('be-material');
  mSel.innerHTML = '<option value="">-- اختر --</option>' +
    (_cache.materials||[]).map(m=>`<option value="${m.id}">${m.name}</option>`).join('');

  document.getElementById('bulk-edit-modal-count').textContent = checked.length + ' إيصال';
  document.getElementById('bulk-edit-progress').style.display = 'none';
  document.getElementById('bulk-edit-save-btn').disabled = false;
  openModal('bulk-edit-modal');
}

async function bulkEditSelected() {
  const checked = document.querySelectorAll('.bulk-select-cb:checked');
  if (!checked.length) return;

  // بناء كائن التعديلات — فقط الحقول المفعّلة
  const updates = {};
  if (document.getElementById('be-chk-entry-date').checked && document.getElementById('be-entry-date').value)
    updates.entry_date = document.getElementById('be-entry-date').value;
  if (document.getElementById('be-chk-loading-date').checked && document.getElementById('be-loading-date').value)
    updates.loading_date = document.getElementById('be-loading-date').value;
  if (document.getElementById('be-chk-supplier').checked && document.getElementById('be-supplier').value) {
    // المورد مش في loading_receipts مباشرة — محتاج نحدّث truck
    updates._supplier_id = parseInt(document.getElementById('be-supplier').value);
  }
  if (document.getElementById('be-chk-quarry').checked && document.getElementById('be-quarry').value)
    updates.quarry_id = parseInt(document.getElementById('be-quarry').value);
  if (document.getElementById('be-chk-material').checked && document.getElementById('be-material').value)
    updates.material_id = parseInt(document.getElementById('be-material').value);
  if (document.getElementById('be-chk-supply-type').checked && document.getElementById('be-supply-type').value)
    updates.supply_type = document.getElementById('be-supply-type').value;
  if (document.getElementById('be-chk-transport-price').checked && document.getElementById('be-transport-price').value !== '')
    updates.transport_price = parseFloat(document.getElementById('be-transport-price').value);
  if (document.getElementById('be-chk-material-price').checked && document.getElementById('be-material-price').value !== '')
    updates.material_price = parseFloat(document.getElementById('be-material-price').value);
  if (document.getElementById('be-chk-notes').checked)
    updates.notes = document.getElementById('be-notes').value || null;

  const activeFields = Object.keys(updates).filter(k=>k!=='_supplier_id');
  if (!activeFields.length && !updates._supplier_id) {
    toast('لم تحدد أي حقل للتعديل', true); return;
  }

  const ids = [...checked].map(cb => parseInt(cb.dataset.id));
  const prog = document.getElementById('bulk-edit-progress');
  prog.style.display = '';
  prog.textContent = '⏳ جاري التعديل...';
  document.getElementById('bulk-edit-save-btn').disabled = true;

  let done = 0;
  const supplierId = updates._supplier_id;
  delete updates._supplier_id;

  // حقول loading_receipts
  if (Object.keys(updates).length > 0) {
    const { error } = await sb.from('loading_receipts').update(updates).in('id', ids);
    if (error) { toast('❌ خطأ: ' + error.message, true); prog.style.display='none'; document.getElementById('bulk-edit-save-btn').disabled=false; return; }
    done = ids.length;
  }

  // تحديث المورد — عن طريق الجرار
  if (supplierId) {
    const { data: recs } = await sb.from('loading_receipts').select('id,truck_id').in('id', ids);
    const truckIds = [...new Set((recs||[]).map(r=>r.truck_id).filter(Boolean))];
    if (truckIds.length) {
      await sb.from('trucks').update({ supplier_id: supplierId }).in('id', truckIds);
    }
    done = ids.length;
  }

  prog.innerHTML = `✅ تم تعديل ${done} إيصال بنجاح`;
  setTimeout(() => {
    closeModal('bulk-edit-modal');
    toggleBulkSelectMode();
    renderReceipts();
  }, 1000);
}

async function bulkDeleteSelected() {
  const checked = document.querySelectorAll('.bulk-select-cb:checked');
  if (!checked.length) { toast('لم تحدد أي إيصال', true); return; }
  if (!confirm(`هل تريد حذف ${checked.length} إيصال نهائياً؟ لا يمكن التراجع.`)) return;
  const ids = [...checked].map(cb => parseInt(cb.dataset.id));
  let deleted = 0;
  for (const id of ids) {
    await sb.from('quarry_ledger').delete().eq('receipt_id', id);
    const { error } = await sb.from('loading_receipts').delete().eq('id', id);
    if (!error) deleted++;
  }
  toast(`تم حذف ${deleted} إيصال نهائياً`);
  _bulkSelectMode = false;
  renderReceipts();
  refreshDashboard();
  const selectBtn = document.getElementById('bulk-select-btn');
  const deleteBtn = document.getElementById('bulk-delete-btn');
  const cancelBtn = document.getElementById('bulk-cancel-btn');
  if (selectBtn) { selectBtn.style.display = ''; deleteBtn.style.display = 'none'; cancelBtn.style.display = 'none'; }
}
