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
$$('#nav button').forEach(b=>b.onclick=()=>{$$('#nav button').forEach(x=>x.classList.toggle('on',x===b));$$('[data-tab]').forEach(s=>s.classList.toggle('hide',s.dataset.tab!==b.dataset.go));window.scrollTo(0,0)});

/* ---------- load / fill ---------- */
async function load(){
  if(recovering){show('vReset');$('#nav').classList.add('hide');return}
  const {data:{session}}=await sb.auth.getSession();
  if(!session){show('vLogin');$('#nav').classList.add('hide');return}
  const {data,error}=await sb.from('act_members').select('act_id, acts(*)').eq('user_id',session.user.id).limit(1);
  if(error){toast('Could not load your act: '+error.message,true);return}
  if(!data.length||!data[0].acts){show('vJoin');$('#nav').classList.add('hide');return}
  act=data[0].acts;fill();show('vApp');$('#nav').classList.remove('hide');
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
  const link=linkFor(a.handle);['#myLink','#shareLink'].forEach(i=>$(i).textContent=link.replace('https://',''));
  $('#hNew').value=a.handle;watchHandle($('#hNew'),$('#hAvail'),a.handle);
  drawQr(link);
}
['#dDecades','#dStyles'].forEach(i=>$(i).addEventListener('input',setOpenOptions));
function openTxt(){$('#openTxt').textContent=$('#isOpen').checked?'Requests are ON':'Requests are OFF'}

/* ---------- save ---------- */
async function save(patch,msg){
  const {data,error}=await sb.from('acts').update(patch).eq('id',act.id).select().single();
  if(error){toast(error.message,true);return false}
  act=data;fill();toast(msg||'Saved');return true;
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
      pay_handles:{venmo:$('#pV').value.trim().replace(/^@/,'')||undefined,cashapp:$('#pCa').value.trim().replace(/^\$/,'')||undefined,paypal:$('#pPp').value.trim()||undefined}};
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
function drawQr(link){
  if(!window.qrcode){$('#qr').textContent='';return}
  const q=qrcode(0,'M');q.addData(link);q.make();
  $('#qr').innerHTML=q.createSvgTag({cellSize:8,margin:4,scalable:true});
}
$('#dlQr').onclick=()=>{
  const svg=$('#qr svg');if(!svg)return;
  const img=new Image(),c=document.createElement('canvas');c.width=c.height=1200;
  img.onload=()=>{const x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,1200,1200);x.drawImage(img,0,0,1200,1200);
    const a=document.createElement('a');a.download=`${act.handle}-request-qr.png`;a.href=c.toDataURL('image/png');a.click()};
  img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(svg));
};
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

sb.auth.onAuthStateChange((ev)=>{if(ev==='PASSWORD_RECOVERY'){recovering=true;show('vReset');$('#nav').classList.add('hide');return}if(ev==='SIGNED_IN'||ev==='SIGNED_OUT')load()});
load();
})();
