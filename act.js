/* Encore Live: DJ / band dashboard (act.html). Talks only to Supabase; RLS keeps each act's data separate. */
(function(){
const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)];
const CFG=window.ENCORE||{};
const show=id=>['vSetup','vLogin','vReset','vJoin','vApp'].forEach(v=>$('#'+v).classList.toggle('hide',v!==id));
const toast=(m,bad)=>{const t=$('#toast');t.textContent=m;t.classList.toggle('bad',!!bad);t.classList.remove('hide');clearTimeout(toast.t);toast.t=setTimeout(()=>t.classList.add('hide'),3500)};
const HANDLE=/^[a-z0-9]([a-z0-9-]{0,28}[a-z0-9])?$/;
const cleanHandle=v=>v.toLowerCase().replace(/[^a-z0-9-]/g,'').slice(0,30);
const list=v=>v.split(',').map(s=>s.trim()).filter(Boolean).slice(0,20);
const https=v=>{v=(v||'').trim();if(!v)return null;if(!/^https?:\/\//i.test(v))v='https://'+v;return /^https:\/\/[^\s]+$/i.test(v)?v:null};
const linkFor=h=>`https://${CFG.requestDomain||'encorerequest.com'}/${h}`;
$$('#jDom,.dom').forEach(e=>e.textContent=(CFG.requestDomain||'encorerequest.com')+'/');

if(!CFG.supabaseUrl||!CFG.supabaseAnonKey||!window.supabase){show('vSetup');return}
if(!CFG.googleSignIn){$('#google').classList.add('hide');$('#google').nextElementSibling.classList.add('hide')}
const sb=window.supabase.createClient(CFG.supabaseUrl,CFG.supabaseAnonKey);
let pages=[];
let act=null,recovering=/type=recovery/.test(location.hash);

/* ---------- sign in ---------- */
let signUp=false;
const back=location.origin+location.pathname;
$('#modeBtn').onclick=()=>{signUp=!signUp;$('#loginTitle').textContent=signUp?'Create your account':'Sign in';$('#pwGo').textContent=signUp?'Create account':'Sign in';
  $('#modeBtn').textContent=signUp?'Already have an account? Sign in':'New to Encore? Create an account';$('#pwHint').textContent=signUp?'(8 or more characters)':'';
  $('#pw').autocomplete=signUp?'new-password':'current-password';$('#forgot').classList.toggle('hide',signUp);$('#loginMsg').textContent=''};
$('#pwGo').onclick=async()=>{
  const email=$('#email').value.trim(),password=$('#pw').value;
  if(!/^\S+@\S+\.\S+$/.test(email)){$('#loginMsg').textContent='Please enter a valid email.';return}
  if(password.length<8){$('#loginMsg').textContent='Passwords need 8 or more characters.';return}
  $('#pwGo').disabled=true;$('#loginMsg').textContent='';
  const {data,error}=signUp?await sb.auth.signUp({email,password,options:{emailRedirectTo:back}}):await sb.auth.signInWithPassword({email,password});
  $('#pwGo').disabled=false;
  if(error){$('#loginMsg').textContent=error.message;return}
  if(signUp&&!data.session)$('#loginMsg').textContent='Check your email and tap the link to confirm your account.';
};
$('#forgot').onclick=async()=>{
  const email=$('#email').value.trim();if(!/^\S+@\S+\.\S+$/.test(email)){$('#loginMsg').textContent='Enter your email above first.';return}
  const {error}=await sb.auth.resetPasswordForEmail(email,{redirectTo:back});
  $('#loginMsg').textContent=error?error.message:'Check your email for a link to choose a new password.';
};
$('#pwNewGo').onclick=async()=>{
  const password=$('#pwNew').value;if(password.length<8){toast('Passwords need 8 or more characters.',true);return}
  const {error}=await sb.auth.updateUser({password});if(error){toast(error.message,true);return}
  recovering=false;toast('Password saved');load();
};
$('#google').onclick=()=>sb.auth.signInWithOAuth({provider:'google',options:{redirectTo:back}});
/* ---------- team logins ---------- */
// An invite link looks like https://encoremix.com/act.html#team=CODE. Keep the code through sign-in.
(function(){const m=location.hash.match(/team=([A-Za-z0-9]{6,20})/);if(m){localStorage.setItem('encore_team',m[1].toUpperCase());history.replaceState(null,'',location.pathname)}})();
function teamCode(){return localStorage.getItem('encore_team')||''}
function teamLink(code){return `${location.origin}/act.html#team=${code}`}
async function loadTeam(){
  if(!act)return;const {data,error}=await sb.rpc('team_list',{p_act:act.id});
  if(error){$('#teamList').innerHTML=`<p class="bad">${esc(error.message)}</p>`;return}
  const own=!!data.owner;$('#teamInvite').classList.toggle('hide',!own);
  $('#teamList').innerHTML=(data.members||[]).map(m=>`<div class="req"><b style="font-size:1rem">${esc(m.email||'')}</b>${m.me?' <span class="pill">you</span>':''} <span class="pill">${m.role==='owner'?'Owner':'Member'}</span>
    ${own&&!m.me?`<div class="acts"><button class="ghost" data-trole="${m.user_id}" data-r="${m.role==='owner'?'member':'owner'}">${m.role==='owner'?'Make member':'Make owner'}</button><button class="ghost" data-tdel="${m.user_id}">Remove</button></div>`:''}</div>`).join('')
    +(data.invites||[]).map(i=>`<div class="req"><b style="font-size:1rem">${esc(i.email)}</b> <span class="pill">invited</span>${own?`<div class="acts"><button class="ghost" data-tcopy="${i.code}">Copy link</button><button class="ghost" data-tcancel="${i.code}">Cancel</button></div>`:''}</div>`).join('');
}
$('#teamList').onclick=async e=>{
  const b=e.target.closest('button');if(!b)return;b.disabled=true;let r;
  if(b.dataset.tdel){if(!b.dataset.armed){b.dataset.armed=1;b.textContent='Tap again to remove';b.disabled=false;return}r=await sb.rpc('team_remove',{p_act:act.id,p_user:b.dataset.tdel})}
  else if(b.dataset.trole)r=await sb.rpc('team_role',{p_act:act.id,p_user:b.dataset.trole,p_role:b.dataset.r});
  else if(b.dataset.tcancel)r=await sb.rpc('team_remove',{p_act:act.id,p_code:b.dataset.tcancel});
  else if(b.dataset.tcopy){try{await navigator.clipboard.writeText(teamLink(b.dataset.tcopy));toast('Invite link copied')}catch(_){toast(teamLink(b.dataset.tcopy))}b.disabled=false;return}
  if(r&&r.error)toast(r.error.message,true);loadTeam()};
$('#tGo').onclick=async()=>{const em=$('#tEmail').value.trim();$('#tGo').disabled=true;
  const {data:code,error}=await sb.rpc('team_invite',{p_act:act.id,p_email:em,p_role:$('#tRole').value});$('#tGo').disabled=false;
  if(error){toast(error.message,true);return}
  const link=teamLink(code),msg=`You're invited to help run ${act.name} on Encore. Sign in with Google or your email here: ${link}`;
  $('#tLink').textContent=link;$('#tOut').classList.remove('hide');
  $('#tMail').href=`mailto:${encodeURIComponent(em)}?subject=${encodeURIComponent('Join '+act.name+' on Encore')}&body=${encodeURIComponent(msg)}`;
  $('#tText').href=`sms:?&body=${encodeURIComponent(msg)}`;
  $('#tCopy').onclick=async()=>{try{await navigator.clipboard.writeText(link);toast('Invite link copied')}catch(_){toast(link)}};
  $('#tEmail').value='';loadTeam()};
$('#jTeamGo').onclick=async()=>{const m=$('#jTeam').value.match(/team=([A-Za-z0-9]{6,20})/)||$('#jTeam').value.trim().match(/^([A-Za-z0-9]{6,20})$/);
  if(!m){toast('Paste the whole invite link you were sent.',true);return}localStorage.setItem('encore_team',m[1].toUpperCase());await load()};
document.addEventListener('click',e=>{if(e.target.closest('[data-go=account]'))loadTeam()});
$('#signOut').onclick=async()=>{await sb.auth.signOut();location.reload()};

/* ---------- handle availability ---------- */
function watchHandle(input,out,current){
  let t;input.addEventListener('input',()=>{
    const v=cleanHandle(input.value);if(v!==input.value)input.value=v;
    clearTimeout(t);out.className='mute';
    if(!v){out.textContent='';return}
    if(v===current){out.textContent='This is your current link.';return}
    if(!HANDLE.test(v)){out.textContent='Use 2 to 30 letters, numbers or dashes.';return}
    out.textContent='Checking...';
    t=setTimeout(async()=>{const {data,error}=await sb.rpc('handle_available',{h:v});
      if(input.value!==v)return;
      if(error){out.textContent='Could not check right now.';return}
      out.className=data?'ok':'bad';out.textContent=data?`${linkFor(v).replace('https://','')} is available`:'That name is taken. Try another.'},350);
  });
}
watchHandle($('#jHandle'),$('#jAvail'));
/* ---------- several pages per account (solo / DJ / full band) ---------- */
const KINDS={band:'Band',dj:'DJ',solo:'Solo',duo:'Duo',other:'Other'};
function drawPages(uid){
  const sel=$('#pageSel');sel.innerHTML='';
  pages.slice().sort((x,y)=>(x.acts.name||'').localeCompare(y.acts.name||'')).forEach(x=>{const a=x.acts,o=document.createElement('option');
    const live=a.is_open&&(!a.closes_at||new Date(a.closes_at)>new Date());
    o.value=x.act_id;o.textContent=`${a.name} (${KINDS[a.kind]||a.kind}) · /${a.handle}${live?' · LIVE':''}`;o.selected=x.act_id===act.id;sel.appendChild(o)});
  const owner=pages.some(x=>x.act_id===act.id&&x.role==='owner');
  $('#pAddBtn').classList.toggle('hide',!owner);$('#pagesHint').textContent=pages.length>1?'Each page has its own link, QR code, songs, look and queue. Switch here, then flip requests on for tonight.':'Have a solo, DJ or full-band show? Give each its own page with its own link, songs and look.';
  sel.classList.toggle('hide',pages.length<2);$('label[for=pageSel]').classList.toggle('hide',pages.length<2);$('#pFwdRow').classList.toggle('hide',pages.length<2);
  $('#pFwd').checked=(act.settings||{}).forward!==false;$('#pDom').textContent=(CFG.requestDomain||'encorerequest.com')+'/';
}
$('#pageSel').onchange=()=>{try{localStorage.setItem('encore_act',$('#pageSel').value)}catch(_){}location.reload()};
$('#pAddBtn').onclick=()=>{$('#pAdd').classList.toggle('hide');$('#pName').focus()};
watchHandle($('#pHandle'),$('#pAvail'));
$('#pName').addEventListener('input',()=>{if(!$('#pHandle').dataset.touched){$('#pHandle').value=cleanHandle($('#pName').value.replace(/\s+/g,''));$('#pHandle').dispatchEvent(new Event('input'));$('#pHandle').dataset.touched=''}});
$('#pHandle').addEventListener('keydown',()=>{$('#pHandle').dataset.touched='1'});
$('#pGo').onclick=async()=>{const name=$('#pName').value.trim(),h=cleanHandle($('#pHandle').value);
  if(!name)return toast('Please enter a page name.',true);if(!HANDLE.test(h))return toast('Please pick a request link (2 to 30 letters, numbers or dashes).',true);
  $('#pGo').disabled=true;const {data,error}=await sb.rpc('add_page',{p_from:act.id,p_name:name,p_handle:h,p_kind:$('#pKind').value,p_copy_songs:$('#pCopy').checked});$('#pGo').disabled=false;
  if(error)return toast(error.message,true);try{localStorage.setItem('encore_act',data)}catch(_){}toast('Page created!');setTimeout(()=>location.reload(),600)};
$('#pFwd').onchange=()=>save({settings:Object.assign({},act.settings||{},{forward:$('#pFwd').checked})},$('#pFwd').checked?'Guests will be sent to your live page':'Guests stay on this page');
$('#jName').addEventListener('input',()=>{if(!$('#jHandle').dataset.touched){$('#jHandle').value=cleanHandle($('#jName').value.replace(/\s+/g,''));$('#jHandle').dispatchEvent(new Event('input'));$('#jHandle').dataset.touched=''}});
$('#jHandle').addEventListener('keydown',()=>$('#jHandle').dataset.touched='1');

$('#jGo').onclick=async()=>{
  const code=$('#jCode').value.trim(),name=$('#jName').value.trim(),h=cleanHandle($('#jHandle').value);
  $('#jMsg').textContent='';
  if(!code||!name||!HANDLE.test(h)){$('#jMsg').textContent='Please fill in the invite code, your name and a link name.';return}
  $('#jGo').disabled=true;
  const {error}=await sb.rpc('claim_invite',{invite_code:code,act_name:name,act_handle:h,act_kind:$('#jKind').value});
  $('#jGo').disabled=false;
  if(error){$('#jMsg').textContent=error.message;return}
  await load();toast('Welcome to Encore!');
};

/* ---------- tabs ---------- */
const TITLES={brand:'Look and logo',tonight:"Tonight's show",queue:'Request queue',songs:'Song list',fans:'Fans',profile:'Profile',defaults:'Tips and payments',share:'QR code and link',account:'Account'};
$$('[data-tab]').forEach(s=>{const t=TITLES[s.dataset.tab];if(t)s.insertAdjacentHTML('afterbegin',`<div class="sub"><button class="back" data-go="home" type="button">&lsaquo; Home</button><h2>${t}</h2></div>`)});
function go(t){$$('#nav button').forEach(x=>x.classList.toggle('on',x.dataset.go===t));$$('[data-tab]').forEach(s=>s.classList.toggle('hide',s.dataset.tab!==t));window.scrollTo(0,0)}
document.addEventListener('click',e=>{const b=e.target.closest('[data-go]');if(b){e.preventDefault();go(b.dataset.go)}});
$('#tPlanSoon').onclick=()=>{$('#tPlanSoon small').textContent='Coming soon to your account'};
$('#isOpen2').onchange=()=>{$('#isOpen').checked=$('#isOpen2').checked;$('#isOpen').dispatchEvent(new Event('change'))};
function tiles(){if(!act)return;$('#isOpen2').checked=$('#isOpen').checked;$('#openTxt2').textContent=$('#openTxt').textContent;
  const w=+($('#qNew').textContent||0);$('#tQueue').textContent=w?`${w} waiting now`:'No requests waiting';
  const sc=($('#sCount').textContent.match(/^(\d+) songs/)||[])[1];$('#tSongs').textContent=sc?`${sc} songs`:'Add your songs';
  const fc=($('#fanCount').textContent.match(/\d+/)||[])[0];$('#tFans').textContent=fc?`${fc} fans so far`:'Your email and text list';
  $('#hName2').textContent=act.name||'Your act';$('#hLinkTxt').textContent=`${CFG.requestDomain||'encorerequest.com'}/${act.handle}`;
  if(act.logo_url&&/^https:/.test(act.logo_url)&&$('#hLogo').getAttribute('src')!==act.logo_url){$('#hLogo').src=act.logo_url;$('#hLogo').classList.remove('hide')}}
setInterval(tiles,1000);

/* ---------- load / fill ---------- */
async function load(){
  if(recovering){show('vReset');$('#nav').classList.add('hide');return}
  const {data:{session}}=await sb.auth.getSession();
  if(!session){show('vLogin');$('#nav').classList.add('hide');return}
  const tc=teamCode();if(tc){localStorage.removeItem('encore_team');const {data:aid,error:te}=await sb.rpc('team_accept',{p_code:tc});if(te)toast(te.message,true);else{try{localStorage.setItem('encore_act',aid)}catch(_){}toast('Welcome to the team!')}}
  const {data,error}=await sb.from('act_members').select('act_id, role, acts(*)').eq('user_id',session.user.id);
  if(error){toast('Could not load your act: '+error.message,true);return}
  const mine=(data||[]).filter(x=>x.acts);if(!mine.length){show('vJoin');$('#nav').classList.add('hide');return}
  let pref='';try{pref=localStorage.getItem('encore_act')||''}catch(_){}
  act=(mine.find(x=>x.act_id===pref)||mine[0]).acts;pages=mine;drawPages(session.user.id);
  try{localStorage.setItem('encore_act',act.id);localStorage.setItem('encore-plan-act',act.handle)}catch(_){}fill();show('vApp');$('#nav').classList.remove('hide');
  if(!load.started){load.started=true;sb.from('admins').select('user_id').eq('user_id',session.user.id).maybeSingle().then(({data})=>{if(data){$('#adminLink').classList.remove('hide');$('#tAdmin').classList.remove('hide')}if(data||CFG.planOn){$('#planLink').classList.remove('hide');$('#tPlan').classList.remove('hide');$('#tPlanSoon').classList.add('hide')}});startQueue();loadSongs();offerImport();loadFans();cardStatus('status');if(/#stripe/.test(location.hash)){go('defaults');history.replaceState(null,'',location.pathname)}if(/#plan/.test(location.hash)){go('account');if(/done/.test(location.hash))toast('Thanks! Your plan updates in a moment.');history.replaceState(null,'',location.pathname);setTimeout(load,4000)}}
}
function setOpenOptions(){
  const opts=[...list($('#dDecades').value),...list($('#dStyles').value)],sel=$('#dOpen'),cur=sel.value||act.open_on||'';
  sel.innerHTML='<option value="">All songs</option>'+opts.map(o=>`<option></option>`).join('');
  opts.forEach((o,i)=>{sel.options[i+1].value=o;sel.options[i+1].textContent=o});sel.value=opts.includes(cur)?cur:'';
}
function fill(){
  const a=act,s=a.socials||{},p=a.pay_handles||{};
  $('#hName').textContent=a.name;
  $('#isOpen').checked=!!a.is_open&&(!a.closes_at||new Date(a.closes_at)>new Date());openTxt();
  $('#venue').value=a.venue||'';
  $('#closes').value=a.closes_at?new Date(new Date(a.closes_at).getTime()-new Date().getTimezoneOffset()*6e4).toISOString().slice(0,16):'';
  if(a.logo_url){$('#logoImg').src=a.logo_url;$('#logoImg').classList.remove('hide')}
  $('#pName').value=a.name||'';$('#pAbout').value=a.about||'';$('#pCity').value=a.city||'';
  $('#pEmail').value=a.email||'';$('#pPhone').value=a.phone||'';$('#pBook').value=a.booking_url||'';
  $('#sFb').value=s.fb||'';$('#sIg').value=s.ig||'';$('#sTt').value=s.tt||'';$('#sYt').value=s.yt||'';$('#sSp').value=s.sp||'';$('#sWeb').value=s.web||'';
  $('#dTip').value=a.tip_default??5;$('#dMin').value=a.tip_min??0;$('#dOpts').value=(a.tip_options||[]).join(', ');
  $('#dDecades').value=(a.decades||[]).join(', ');$('#dStyles').value=(a.styles||[]).join(', ');setOpenOptions();
  $('#pV').value=p.venmo||'';$('#pCa').value=p.cashapp||'';$('#pPp').value=p.paypal||'';
  const off=Array.isArray(p.off)?p.off:[];$$('[data-pay]').forEach(x=>x.checked=!off.includes(x.dataset.pay));
  const st=a.settings||{};$('#dMode').value=['list','any','both'].includes(st.song_mode)?st.song_mode:'list';
  const link=linkFor(a.handle);['#myLink','#shareLink'].forEach(i=>$(i).textContent=link.replace('https://',''));
  $('#hNew').value=a.handle;watchHandle($('#hNew'),$('#hAvail'),a.handle);
  drawQr(link);
  loadLinks();
  $('#tvLink').href='tv.html?a='+encodeURIComponent(a.handle);
}
['#dDecades','#dStyles'].forEach(i=>$(i).addEventListener('input',setOpenOptions));
function openTxt(){$('#openTxt').textContent=$('#isOpen').checked?'Requests are ON':'Requests are OFF'}

/* ---------- save ---------- */
async function save(patch,msg){
  const {data,error}=await sb.from('acts').update(patch).eq('id',act.id).select().single();
  if(error){toast(error.message,true);return false}
  act=data;fill();const pg=pages.find(x=>x.act_id===act.id);if(pg){pg.acts=act;drawPages()}toast(msg||'Saved');return true;
}
$('#isOpen').onchange=()=>{openTxt();save({is_open:$('#isOpen').checked},$('#isOpen').checked?'Requests are ON':'Requests are OFF')};
$$('[data-save]').forEach(b=>b.onclick=async()=>{
  b.disabled=true;const k=b.dataset.save;let patch;
  if(k==='tonight'){const c=$('#closes').value;patch={venue:$('#venue').value.trim()||null,closes_at:c?new Date(c).toISOString():null}}
  if(k==='profile'){
    const bad=[];const sl={};[['fb','#sFb'],['ig','#sIg'],['tt','#sTt'],['yt','#sYt'],['sp','#sSp'],['web','#sWeb']].forEach(([key,id])=>{const raw=$(id).value.trim();if(!raw)return;const u=https(raw);if(u)sl[key]=u;else bad.push(key)});
    const book=$('#pBook').value.trim();const bu=book?https(book):null;
    if(bad.length||(book&&!bu)){toast('Please check your links. They must be web addresses.',true);b.disabled=false;return}
    if(!$('#pName').value.trim()){toast('Please enter your name.',true);b.disabled=false;return}
    patch={name:$('#pName').value.trim(),about:$('#pAbout').value.trim()||null,city:$('#pCity').value.trim()||null,email:$('#pEmail').value.trim()||null,phone:$('#pPhone').value.trim()||null,booking_url:bu,socials:sl};
  }
  if(k==='defaults'){
    const tip=Math.max(0,+$('#dTip').value||0),min=Math.max(0,+$('#dMin').value||0);
    const opts=[...new Set(list($('#dOpts').value).map(n=>Math.round(+n)).filter(n=>n>0&&n<=500))].sort((x,y)=>x-y).slice(0,8);
    if(tip&&tip<min){toast('The suggested tip cannot be below the minimum.',true);b.disabled=false;return}
    patch={tip_default:tip,tip_min:min,tip_options:opts.length?opts:[2,5,10,20],decades:list($('#dDecades').value),styles:list($('#dStyles').value),open_on:$('#dOpen').value||null,
      pay_handles:{venmo:$('#pV').value.trim().replace(/^@/,'')||undefined,cashapp:$('#pCa').value.trim().replace(/^\$/,'')||undefined,paypal:$('#pPp').value.trim()||undefined,off:$$('[data-pay]').filter(x=>!x.checked).map(x=>x.dataset.pay)},
      settings:Object.assign({},act.settings||{},{song_mode:$('#dMode').value})};
  }
  await save(patch);b.disabled=false;
});

/* ---------- logo ---------- */
$('#logoFile').onchange=async e=>{
  const f=e.target.files[0];if(!f)return;
  if(f.size>2*1024*1024){toast('That file is over 2 MB.',true);return}
  const ext=(f.name.split('.').pop()||'png').toLowerCase().replace(/[^a-z]/g,'');
  const path=`${act.id}/logo-${Date.now()}.${ext}`;
  toast('Uploading...');
  const {error}=await sb.storage.from('logos').upload(path,f,{upsert:true,contentType:f.type});
  if(error){toast('Upload failed: '+error.message,true);return}
  const {data}=sb.storage.from('logos').getPublicUrl(path);
  await save({logo_url:data.publicUrl},'Logo saved');
};

/* ---------- link, QR ---------- */
// QR codes use the highest error correction (H), so they still scan when printed huge, scuffed or partly covered.
let qrM=null;
function drawQr(link){
  if(!window.qrcode){$('#qr').textContent='';return}
  const q=qrcode(0,'H');q.addData(link);q.make();
  const n=q.getModuleCount();qrM=[];for(let r=0;r<n;r++){const row=[];for(let c=0;c<n;c++)row.push(q.isDark(r,c));qrM.push(row)}
  $('#qr').innerHTML=qrSvg(false);
}
function qrSvg(print){
  const n=qrM.length,m=4,t=n+2*m;let d='';
  qrM.forEach((row,r)=>row.forEach((on,c)=>{if(on)d+=`M${c+m} ${r+m}h1v1h-1z`}));
  const size=print?' width="36in" height="36in"':'';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${t} ${t}"${size} shape-rendering="crispEdges"><rect width="${t}" height="${t}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
function qrPdf(){
  // One 36 x 36 inch page (2592 pt), black squares on white: vector, sharp at any size.
  const n=qrM.length,m=4,t=n+2*m,P=2592,u=P/t;let ops='1 1 1 rg 0 0 '+P+' '+P+' re f\n0 0 0 rg\n';
  qrM.forEach((row,r)=>row.forEach((on,c)=>{if(on)ops+=`${((c+m)*u).toFixed(3)} ${(P-(r+m+1)*u).toFixed(3)} ${u.toFixed(3)} ${u.toFixed(3)} re\n`}));ops+='f\n';
  const objs=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${P} ${P}] /Contents 4 0 R /Resources << >> >>`,
    `<< /Length ${ops.length} >>\nstream\n${ops}endstream`];
  let out='%PDF-1.4\n';const offs=[];
  objs.forEach((o,i)=>{offs.push(out.length);out+=`${i+1} 0 obj\n${o}\nendobj\n`});
  const x=out.length;out+=`xref\n0 ${objs.length+1}\n0000000000 65535 f \n`+offs.map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('');
  out+=`trailer\n<< /Size ${objs.length+1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return out;
}
function dl(name,blob){const a=document.createElement('a');a.download=name;a.href=URL.createObjectURL(blob);document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},2000)}
$('#dlQr').onclick=()=>{if(!qrM)return;
  const n=qrM.length,m=4,t=n+2*m,S=4000,u=Math.floor(S/t),W=u*t,c=document.createElement('canvas');c.width=c.height=W;
  const x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,W,W);x.fillStyle='#000';
  qrM.forEach((row,r)=>row.forEach((on,k)=>{if(on)x.fillRect((k+m)*u,(r+m)*u,u,u)}));
  c.toBlob(b=>dl(`${act.handle}-qr-${W}px.png`,b),'image/png')};
$('#dlSvg').onclick=()=>{if(qrM)dl(`${act.handle}-qr-print.svg`,new Blob([qrSvg(true)],{type:'image/svg+xml'}))};
$('#dlPdf').onclick=()=>{if(qrM)dl(`${act.handle}-qr-36in.pdf`,new Blob([qrPdf()],{type:'application/pdf'}))};
const copy=async()=>{try{await navigator.clipboard.writeText(linkFor(act.handle));toast('Link copied')}catch(e){toast(linkFor(act.handle))}};
$('#copyLink').onclick=copy;$('#copyLink2').onclick=copy;
$('#hSave').onclick=async()=>{
  const h=cleanHandle($('#hNew').value);if(h===act.handle)return;
  if(!HANDLE.test(h)){toast('Use 2 to 30 letters, numbers or dashes.',true);return}
  if(!confirmChange.armed){confirmChange.armed=true;$('#hSave').textContent='Tap again to confirm';setTimeout(()=>{confirmChange.armed=false;$('#hSave').textContent='Change link'},5000);return}
  confirmChange.armed=false;$('#hSave').textContent='Change link';
  await save({handle:h},'Link changed');
};
const confirmChange={armed:false};

/* ---------- live queue ---------- */
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>'$'+(Math.round(+n*100)/100).toFixed(+n%1?2:0);
const PAYN={venmo:'Venmo',cashapp:'Cash App',paypal:'PayPal',card:'Card',none:''};
const CARDN={pending:'card not added',held:'card held',charged:'card charged',released:'hold released',failed:'card failed'};
let reqs=[],chan=null,qTimer=null;
async function loadQueue(){
  if(!act)return;
  const since=new Date(Date.now()-12*3600e3).toISOString();
  const {data,error}=await sb.from('requests').select('*').eq('act_id',act.id).gte('created_at',since).order('created_at',{ascending:true}).limit(500);
  if(error){$('#qList').innerHTML=`<p class="bad">${esc(error.message)}</p>`;return}
  reqs=data;drawQueue();
}
function reqRow(r,done){
  const who=[r.guest_name,r.message].filter(Boolean).map(esc).join(' · ');
  const tip=r.tip>0?`<span class="tip">${money(r.tip)}</span>`:'';
  const pay=r.tip>0?(r.pay_method==='card'?`<span class="pill">${CARDN[r.card_status]||'card'}</span>`:`<span class="pill">${PAYN[r.pay_method]||''}${r.status==='played'?(r.paid?' · paid':' · not paid yet'):''}</span>`):'';
  const t=new Date(r.created_at).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});
  const btns=done
    ?r.card_status==='charged'?'':`<div class="acts">${r.status==='played'&&r.tip>0&&r.pay_method!=='card'?`<button class="ghost" data-r="${r.id}" data-paid="${r.paid?0:1}">${r.paid?'Undo paid':'Paid'}</button>`:''}<button class="ghost" data-r="${r.id}" data-st="new">Back to queue</button></div>`
    :`<div class="acts"><button data-r="${r.id}" data-st="played">Played</button><button class="ghost" data-r="${r.id}" data-st="skipped">Skip</button></div>`;
  return `<div class="req">${tip}<b>${esc(r.song)}</b>${r.artist?` <span class="mute">${esc(r.artist)}</span>`:''}${done?`<span class="pill">${r.status}</span>`:''}${pay}<div class="mute">${t}${who?' · '+who:''}</div>${btns}</div>`;
}
function drawQueue(){
  const waiting=reqs.filter(r=>r.status==='new').sort((a,b)=>b.tip-a.tip||new Date(a.created_at)-new Date(b.created_at));
  const done=reqs.filter(r=>r.status!=='new').sort((a,b)=>new Date(b.updated_at)-new Date(a.updated_at));
  const played=reqs.filter(r=>r.status==='played');
  $('#qNew').textContent=waiting.length;$('#qPlayed').textContent=played.length;
  $('#qTips').textContent=money(played.reduce((s,r)=>s+(+r.tip||0),0));
  $('#qList').innerHTML=waiting.length?waiting.map(r=>reqRow(r,false)).join(''):'<p class="mute">No requests waiting.</p>';
  $('#qDone').innerHTML=done.length?done.map(r=>reqRow(r,true)).join(''):'<p class="mute">Nothing yet.</p>';
  const qb=$('#nav [data-go=queue]');if(qb)qb.textContent=waiting.length?`Queue (${waiting.length})`:'Queue';
}
document.addEventListener('click',async e=>{
  const b=e.target.closest('[data-r]');if(!b)return;
  const patch=b.dataset.st?{status:b.dataset.st}:{paid:b.dataset.paid==='1'};
  b.disabled=true;
  const {data,error}=await sb.from('requests').update(patch).eq('id',b.dataset.r).select().single();
  b.disabled=false;
  if(error){toast(error.message,true);return}
  reqs=reqs.map(r=>r.id===data.id?data:r);drawQueue();
  if(data.pay_method==='card'&&data.stripe_pi&&b.dataset.st){
    const {data:res,error:e2}=await sb.functions.invoke('card-settle',{body:{request_id:data.id}});
    if(e2||res?.error){toast('Card: '+(res?.error||e2.message),true);return}
    const x=reqs.find(q=>q.id===data.id);if(x){x.card_status=res.card_status;if(res.card_status==='charged')x.paid=true}drawQueue();
    if(res.card_status==='charged')toast(`Card tip of ${money(data.tip)} charged`);
  }
});

/* ---------- membership plan ---------- */
// CFG.plans = {pro:'$10/month'} once the membership can be bought. LINKS comes from links_status (supabase/phase11.sql).
const MEMBER='<p><b>Pro, $10 a month: Bring your fans back for the next show</b></p><ul><li>Coming soon: announce upcoming shows by email and text to the fans who signed up. Texting will cost extra.</li><li>Add your own Venmo and Cash App links.</li><li>Plan unlimited events with client forms and timelines.</li></ul><p class="mute">Announcements go only to fans who chose to get them, and they can opt out at any time.</p>';
let LINKS={needed:false,covered:false,via:null};
async function loadLinks(){
  LINKS={needed:false,covered:false,via:null};drawPlan();
  const id=act.id,{data}=await sb.rpc('links_status',{p_act:id});
  if(!act||act.id!==id)return;
  LINKS=data||{needed:false,covered:false,via:null};drawPlan();
}
function drawPlan(){
  const own=['pro','premium'].includes(act.plan),on=own||LINKS.covered,P=(CFG.plans||{}).pro;
  $('#planTxt').innerHTML=(on?'<b>Pro.</b> Your own Venmo and Cash App links are included.'
    :LINKS.needed?'<b>Free.</b> Card tips are included. Pro adds your own Venmo and Cash App links.':'<b>Free.</b>')
    +(LINKS.via&&!own?` Covered by Pro on ${esc(LINKS.via)}.`:'')
    +(own&&act.plan_renews_at?` Renews ${new Date(act.plan_renews_at).toLocaleDateString()}.`:'')
    +" Encore takes no cut of your tips. Guests who tip by card pay Encore a small service fee on top, and Stripe's card fee comes out of the payment.";
  const join=!on&&P?MEMBER+`<button data-plan="pro">Get Pro for ${esc(P)}</button><p class="mute">Covers all of your pages. Renews every month until you cancel, and you can cancel any time.</p>`:'';
  $('#planBtns').innerHTML=join||(own&&act.stripe_customer_id?'<button class="ghost" data-plan="portal">Change or cancel Pro</button>':on?'':MEMBER+'<p class="mute">Pro is coming soon.</p>');
  const locked=LINKS.needed&&!on;
  $('#linkLock').classList.toggle('hide',!locked);
  $('#linkLock').innerHTML=locked?'<p><b>Your Venmo and Cash App links are not showing to guests.</b> They come with Pro. Your links are saved here and turn on as soon as you join.</p>'+(P?`<button data-plan="pro">Get Pro for ${esc(P)}</button><p class="mute">Renews every month until you cancel.</p>`:''):'';
}
document.addEventListener('click',async e=>{
  const b=e.target.closest('[data-plan]');if(!b)return;b.disabled=true;
  const body=b.dataset.plan==='portal'?{action:'portal',act_id:act.id}:{action:'checkout',plan:b.dataset.plan,act_id:act.id};
  const {data,error}=await sb.functions.invoke('billing',{body});
  b.disabled=false;
  const why=data?.error||(await error?.context?.json?.().catch(()=>null))?.error;
  if(error||!data?.url){toast(why||'Pro is not available yet.',true);return}
  location.href=data.url;
});

/* ---------- card payments (Stripe Connect) ---------- */
async function cardStatus(action){
  $('#cardGo').classList.add('hide');$('#cardReuse').classList.add('hide');
  if(!CFG.stripePublishableKey){$('#cardTxt').textContent='Card payments are coming soon.';return}
  if(action==='start'||!act.card_ready)$('#cardTxt').textContent=action==='start'?'Opening Stripe...':'Checking...';
  const {data,error}=await sb.functions.invoke('stripe-connect',{body:{action,act_id:act.id}});
  if(error||data?.error){$('#cardTxt').textContent='Card setup is not available yet. '+(data?.error||'');return}
  if(data.url){location.href=data.url;return}
  act.card_ready=data.ready;
  $('#cardTxt').innerHTML=data.ready?'<span class="ok">Cards are ON.</span> Guests can tip with a card or Apple Pay / Google Pay.':data.started?'Stripe still needs a few details from you.':'Take card tips, Apple Pay and Google Pay. Payouts go to your bank through Stripe.';
  if(!data.owner){if(!data.ready)$('#cardTxt').textContent='The account owner can turn on card payments.';return}
  if(data.reuse){$('#cardReuse').textContent=`Use the same Stripe account as ${data.reuse}`;$('#cardReuse').classList.remove('hide')}
  $('#cardGo').textContent=data.ready?'Open my Stripe payouts':data.started?'Finish Stripe setup':'Set up card payments';
  $('#cardGo').dataset.act=data.ready?'dashboard':'start';
  $('#cardGo').classList.remove('hide');
}
$('#cardReuse').onclick=()=>cardStatus('reuse');
$('#cardGo').onclick=()=>cardStatus($('#cardGo').dataset.act||'start');
function startQueue(){
  loadQueue();
  if(chan)sb.removeChannel(chan);
  chan=sb.channel('q-'+act.id).on('postgres_changes',{event:'*',schema:'public',table:'requests',filter:'act_id=eq.'+act.id},p=>{
    const r=p.new;if(!r||!r.id)return;
    const i=reqs.findIndex(x=>x.id===r.id);
    if(i<0){reqs.push(r);if(r.status==='new')toast(`New request: ${r.song}${r.tip>0?' ('+money(r.tip)+')':''}`)}else reqs[i]=r;
    drawQueue();
  }).subscribe();
  clearInterval(qTimer);qTimer=setInterval(loadQueue,30000);  // backup in case live updates drop
}

/* ---------- fans ---------- */
let fans=[];
async function loadFans(){
  const {data,error}=await sb.from('fans').select('name,email,phone,want_email,want_text,created_at').eq('act_id',act.id).order('created_at',{ascending:false}).limit(5000);
  if(error){$('#fanList').textContent='';return}
  fans=data;$('#fanCount').textContent=fans.length?`(${fans.length})`:'';
  $('#fanList').innerHTML=fans.slice(0,10).map(f=>`<div class="req"><b>${esc(f.name||'Fan')}</b> <span class="mute">${esc(f.email||f.phone)}</span>${f.want_text?'<span class="pill">texts</span>':''}${f.want_email?'<span class="pill">email</span>':''}</div>`).join('')||'<p class="mute">No fans yet. They can follow you from your request page.</p>';
}
$('#fanCsv').onclick=()=>{
  if(!fans.length){toast('No fans yet.');return}
  const q=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const csv=['Name,Email,Phone,Email list,Text alerts,Joined',...fans.map(f=>[f.name,f.email,f.phone,f.want_email?'yes':'no',f.want_text?'yes':'no',new Date(f.created_at).toLocaleDateString()].map(q).join(','))].join('\n');
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download=`${act.handle}-fans.csv`;a.click();
};

/* ---------- songs ---------- */
let songs=[];
async function loadSongs(){
  const {data,error}=await sb.from('songs').select('id,title,artist,decade,styles').eq('act_id',act.id).order('title').limit(3000);
  if(error){$('#sCount').textContent=error.message;return}
  songs=data;drawSongs();
}
function drawSongs(){
  $('#sCount').textContent=songs.length?`${songs.length} songs on your request page.`:'No songs yet. Add some below so guests can pick from your list.';
  const f=$('#sFind').value.trim().toLowerCase();
  const rows=(f?songs.filter(s=>(s.title+' '+s.artist).toLowerCase().includes(f)):songs).slice(0,60);
  $('#sList').innerHTML=rows.map(s=>`<div class="req"><b>${esc(s.title)}</b> <span class="mute">${esc(s.artist)}</span>${s.decade?`<span class="pill">${esc(s.decade)}</span>`:''}${s.styles?`<span class="pill">${esc(s.styles.replace(/\|/g,', '))}</span>`:''}<div class="acts"><button class="ghost" data-del="${s.id}">Remove</button></div></div>`).join('')+(songs.length>rows.length&&!f?`<p class="mute">Showing 60. Search to find others.</p>`:'');
}
$('#sFind').addEventListener('input',drawSongs);
$('#sList').addEventListener('click',async e=>{
  const b=e.target.closest('[data-del]');if(!b)return;
  const {error}=await sb.from('songs').delete().eq('id',b.dataset.del);
  if(error){toast(error.message,true);return}
  songs=songs.filter(s=>String(s.id)!==b.dataset.del);drawSongs();
});
function parseSongs(text){
  return text.split(/\r?\n/).map(l=>l.trim()).filter(Boolean).map(l=>{
    let t,a='',d='',st='';
    if(l.includes('\t')){[t,a='',d='',st='']=l.split('\t').map(x=>x.trim())}
    else{const m=l.split(/\s+[-–—]\s+/);t=m[0];a=m.slice(1).join(' - ')}
    return {title:(t||'').slice(0,120),artist:a.slice(0,120),decade:d.slice(0,20),styles:st.split(/[|,/]/).map(x=>x.trim()).filter(Boolean).join('|').slice(0,80)};
  }).filter(s=>s.title&&!/^title$/i.test(s.title));
}
async function addSongs(list,msg){
  const have=new Set(songs.map(s=>(s.title+'|'+s.artist).toLowerCase()));
  const rows=list.filter(s=>{const k=(s.title+'|'+s.artist).toLowerCase();if(have.has(k))return false;have.add(k);return true}).map(s=>({...s,act_id:act.id}));
  if(!rows.length){toast('Those songs are already on your list.');return}
  for(let i=0;i<rows.length;i+=500){const {error}=await sb.from('songs').insert(rows.slice(i,i+500));if(error){toast(error.message,true);break}}
  await loadSongs();toast(msg||`Added ${rows.length} songs`);
}
$('#sAdd').onclick=async()=>{const l=parseSongs($('#sPaste').value);if(!l.length){toast('Paste at least one song first.',true);return}
  $('#sAdd').disabled=true;await addSongs(l);$('#sAdd').disabled=false;$('#sPaste').value=''};
$('#oAdd').onclick=async()=>{const t=$('#oT').value.trim();if(!t){toast('Type the song title first.',true);return}
  $('#oAdd').disabled=true;await addSongs([{title:t.slice(0,120),artist:$('#oA').value.trim().slice(0,120),decade:$('#oD').value.trim().slice(0,20),styles:$('#oS').value.split(/[|,/]/).map(x=>x.trim()).filter(Boolean).join('|').slice(0,80)}],'Song added');
  $('#oAdd').disabled=false;['#oT','#oA','#oD','#oS'].forEach(i=>$(i).value='');$('#oT').focus()};
$('#sTpl').onclick=()=>{const csv='Title,Artist,Decade,Genre\r\nMr. Brightside,The Killers,2000s,Rock\r\nWagon Wheel,Darius Rucker,2010s,Country\r\n';
  const a=document.createElement('a');a.download='encore-song-list-template.csv';a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));document.body.appendChild(a);a.click();setTimeout(()=>a.remove(),1000)};
function csvRows(text){const out=[];let row=[],f='',q=false;
  for(let i=0;i<text.length;i++){const c=text[i];
    if(q){if(c==='"'){if(text[i+1]==='"'){f+='"';i++}else q=false}else f+=c}
    else if(c==='"')q=true;else if(c===','||c==='\t'||c===';'){row.push(f);f=''}else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(f);out.push(row);row=[];f=''}else f+=c}
  if(f||row.length){row.push(f);out.push(row)}return out}
function rowsToSongs(rows){
  rows=rows.map(r=>r.map(x=>String(x??'').trim())).filter(r=>r.some(Boolean));if(!rows.length)return[];
  const hd=rows[0].map(x=>x.toLowerCase());const find=re=>hd.findIndex(x=>re.test(x));
  let ti=find(/^(title|song|song title|track|name)$/),ai=find(/^(artist|band|performer|by)$/),di=find(/^(decade|year|era)$/),si=find(/^(genre|style|styles|category)$/);
  let body=rows;if(ti>=0)body=rows.slice(1);else{ti=0;ai=1;di=2;si=3}
  return body.map(r=>{let d=r[di]||'';
    if(/^\d{4}$/.test(r[di]||''))d=(+r[di]<2000?String(r[di]).slice(2,3)+'0s':String(r[di]).slice(0,3)+'0s');
    return {title:(r[ti]||'').slice(0,120),artist:(ai>=0?r[ai]||'':'').slice(0,120),decade:(di>=0?d:'').slice(0,20),styles:(si>=0?r[si]||'':'').split(/[|,/]/).map(x=>x.trim()).filter(Boolean).join('|').slice(0,80)}}).filter(s=>s.title)}
function loadXlsx(){return window.XLSX?Promise.resolve():new Promise((ok,no)=>{const s=document.createElement('script');s.src='https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';s.onload=ok;s.onerror=no;document.head.appendChild(s)})}
$('#sFile').onchange=async()=>{const f=$('#sFile').files[0];if(!f)return;const m=$('#sFileMsg');m.className='mute';m.textContent='Reading '+f.name+'...';
  try{let rows;
    if(/\.(xlsx|xls)$/i.test(f.name)){await loadXlsx();const wb=XLSX.read(await f.arrayBuffer(),{type:'array'});rows=XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{header:1,raw:false})}
    else rows=csvRows(await f.text());
    const list=rowsToSongs(rows);if(!list.length){m.className='bad';m.textContent='No songs found. Make sure the first column is the song title.';return}
    m.textContent=`Found ${list.length} songs. Adding...`;await addSongs(list);m.textContent=`Done: ${f.name}`;
  }catch(e){m.className='bad';m.textContent='Could not read that file. Try saving it as .xlsx or .csv.'}
  $('#sFile').value=''};
$('#sClear').onclick=async()=>{
  if(!songs.length)return;
  if(!$('#sClear').dataset.armed){$('#sClear').dataset.armed='1';$('#sClear').textContent='Tap again to delete all songs';setTimeout(()=>{delete $('#sClear').dataset.armed;$('#sClear').textContent='Delete all songs'},5000);return}
  delete $('#sClear').dataset.armed;$('#sClear').textContent='Delete all songs';
  const {error}=await sb.from('songs').delete().eq('act_id',act.id);if(error){toast(error.message,true);return}
  songs=[];drawSongs();toast('Song list cleared');
};
// Acts that already have a list on the original request page (songs/<handle>.json) can bring it over in one tap.
async function offerImport(){
  try{const r=await fetch(`songs/${act.handle}.json`,{cache:'no-store'});if(!r.ok)return;const j=await r.json();
    const rows=(Array.isArray(j)?j:j.songs||[]).filter(Array.isArray).map(x=>({title:String(x[0]||'').slice(0,120),artist:String(x[1]||'').slice(0,120),styles:String(x[3]||'').slice(0,80),decade:String(x[4]||'').slice(0,20)})).filter(s=>s.title);
    if(!rows.length)return;const b=$('#sImport');b.textContent=`Bring over your current list (${rows.length} songs)`;b.classList.remove('hide');
    b.onclick=async()=>{b.disabled=true;await addSongs(rows);b.disabled=false};
  }catch(e){}
}

sb.auth.onAuthStateChange((ev)=>{if(ev==='PASSWORD_RECOVERY'){recovering=true;show('vReset');$('#nav').classList.add('hide');return}if(ev==='SIGNED_IN'||ev==='SIGNED_OUT')load()});
load();
/* ---------- look and logo ---------- */
let look={};
function lookDraw(){
  const v=EncoreBrand.vars(look),s=$('#bPrev').style;
  [['--pbg','--bg'],['--pcard','--card'],['--pline','--line'],['--pfield','--field'],['--pacc','--accent'],['--pon','--on'],['--psel','--sel']].forEach(([k,f])=>s.setProperty(k,v[f]));
  $('#bAcc').innerHTML=EncoreBrand.ACCENTS.map(([n,c])=>`<button type="button" title="${n}" aria-label="${n}" data-c="${c}" class="${(look.accent||'#f5b700').toLowerCase()===c?'on':''}" style="background:${c}"></button>`).join('');
  $('#bBg').innerHTML=EncoreBrand.BACKS.map(([n,c])=>`<button type="button" title="${n}" aria-label="${n}" data-b="${c}" class="${(look.bg||'#0b0d14').toLowerCase()===c?'on':''}" style="background:${c};border-color:${(look.bg||'#0b0d14').toLowerCase()===c?'#fff':'#444'}"></button>`).join('');
  $('#bAccC').value=v['--accent'];$('#bpName').textContent=(act&&act.name)||'Your act';
  if(act)$('#bOpen').href=`r/?a=${encodeURIComponent(act.handle)}`;
}
$('#bAcc').onclick=e=>{const b=e.target.closest('[data-c]');if(b){look.accent=b.dataset.c;lookDraw()}};
$('#bBg').onclick=e=>{const b=e.target.closest('[data-b]');if(b){look.bg=b.dataset.b;lookDraw()}};
$('#bAccC').oninput=()=>{look.accent=$('#bAccC').value;lookDraw()};
$('#bSave').onclick=async()=>{$('#bSave').disabled=true;await save({colors:Object.assign({},act.colors||{},{accent:look.accent||'#f5b700',bg:look.bg||'#0b0d14'})},'Your look is saved');$('#bSave').disabled=false};
document.addEventListener('click',e=>{const b=e.target.closest('[data-go=brand]');if(b&&act){look=Object.assign({},act.colors||{});lookDraw()}});
})();
