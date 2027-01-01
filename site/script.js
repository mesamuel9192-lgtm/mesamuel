{
const $=(s,r=document)=>r.querySelector(s), $$=(s,r=document)=>[...r.querySelectorAll(s)];

// Header menus: click or hover on desktop, accordion on small screens.
const items=$$('.item'), top=$('.top'), wide=matchMedia('(min-width:1061px)');
const show=(it,on)=>{it.classList.toggle('open',on);$('.tab',it).setAttribute('aria-expanded',on)};
const closeAll=x=>items.forEach(i=>i!==x&&show(i,false));
const closeMenu=()=>{closeAll();if(top){top.classList.remove('menu');$('.burger').setAttribute('aria-expanded',false)}};
items.forEach(it=>{
  let hovered=0,timer;
  $('.tab',it).addEventListener('click',()=>{
    const on=!it.classList.contains('open')||Date.now()-hovered<400; // hover just opened it
    closeAll(it);show(it,on);
  });
  it.addEventListener('pointerenter',e=>{if(e.pointerType!=='mouse'||!wide.matches)return;clearTimeout(timer);if(!it.classList.contains('open'))hovered=Date.now();closeAll(it);show(it,true)});
  it.addEventListener('pointerleave',e=>{if(e.pointerType==='mouse'&&wide.matches)timer=setTimeout(()=>show(it,false),180)});
});
$('.burger')?.addEventListener('click',e=>{const on=top.classList.toggle('menu');e.currentTarget.setAttribute('aria-expanded',on);if(!on)closeAll()});
document.addEventListener('click',e=>{if(top&&!e.target.closest('.top'))closeMenu()});
document.addEventListener('keydown',e=>{if(e.key!=='Escape')return;const o=$('.item.open');if(o){show(o,false);$('.tab',o).focus()}else if(top?.classList.contains('menu')){closeMenu();$('.burger').focus()}});

// Care types inside the "Find care" menu.
const tabs=$$('.side button');
const pick=b=>tabs.forEach(t=>{const on=t===b;t.setAttribute('aria-selected',on);t.tabIndex=on?0:-1;$('#'+t.getAttribute('aria-controls')).hidden=!on});
tabs.forEach((b,i)=>{
  b.addEventListener('click',()=>pick(b));
  b.addEventListener('pointerenter',e=>{if(e.pointerType==='mouse'&&wide.matches)pick(b)});
  b.addEventListener('keydown',e=>{const d={ArrowDown:1,ArrowRight:1,ArrowUp:-1,ArrowLeft:-1}[e.key];if(!d)return;e.preventDefault();const n=tabs[(i+d+tabs.length)%tabs.length];pick(n);n.focus()});
});

// Links to pages that do not exist yet.
let gone;
document.addEventListener('click',e=>{
  const a=e.target.closest('a[data-soon]');if(!a)return;
  e.preventDefault();const t=$('.toast');t.textContent=a.closest('.social')?`Our ${a.dataset.soon} page isn't set up yet.`:`"${a.dataset.soon}" isn't available yet.`;t.hidden=false;
  clearTimeout(gone);gone=setTimeout(()=>t.hidden=true,3500);
});

// Home page: name the visitor's area (estimated by the host from their IP address; nothing is stored)
// and point the two buttons at searches around it.
const geoLine=$('#geo-line');
if(geoLine&&$('#geo-care')){
  fetch('/api/geo/ip',{credentials:'same-origin'}).then(r=>r.ok?r.json():null).then(g=>{
    if(!g?.found)return;
    const near='&lat='+g.lat+'&lng='+g.lng+'&zip='+encodeURIComponent(g.zip);
    geoLine.textContent="You're near ";const b=document.createElement('b');b.textContent=g.city+', '+g.state;geoLine.append(b,'. Search starts from there, or type another ZIP code.');
    // Hero search: start from the visitor's area (they can change the ZIP code).
    const zip=$('#hs-zip');if(zip&&!zip.value)zip.value=g.zip;
    const care=$('#geo-care');if(care)care.href='/search?type=jobs&care=1'+near;
    $$('[data-near]').forEach(x=>{x.href+=near});
  }).catch(()=>{});
}
// Contact and listing forms: check the fields, then say nothing was sent.
$$('form[data-check]').forEach(f=>f.addEventListener('submit',e=>{
  e.preventDefault();const note=$('#'+f.dataset.check);let first=null;
  $$('.err',f).forEach(x=>x.remove());
  $$('[data-required]',f).forEach(x=>{
    const v=x.value.trim(),ok=x.type==='email'?/^\S+@\S+\.\S+$/.test(v):'zip' in x.dataset?/^\d{5}$/.test(v):!!v;
    x.setAttribute('aria-invalid',!ok);
    if(!ok){const p=document.createElement('p');p.className='err';p.id=x.id+'-err';p.textContent=x.dataset.required;x.setAttribute('aria-describedby',p.id);x.after(p);first??=x}
    else x.removeAttribute('aria-describedby');
  });
  note.textContent='';
  if(first){first.focus();return}
  // Help page "Contact us": saved for the team (Admin → Feedback).
  if(f.dataset.send==='contact'){
    const KIND={'A question about finding care':'question','A question about finding jobs':'question','Safety concern':'safety','Listing a business':'business','Press':'press','Feedback about SkiledJob':'feedback'};
    const btn=$('button',f);btn.disabled=true;
    sendFeedback({kind:KIND[$('#h-topic').value]||'other',name:$('#h-name').value.trim(),email:$('#h-email').value.trim(),message:$('#h-msg').value.trim(),page:location.pathname})
      .then(()=>{note.textContent="Thanks! Your message was sent. We'll reply to the email address you gave.";f.reset()})
      .catch(err=>{note.textContent=err.message||"Your message couldn't be sent. Please try again."})
      .finally(()=>{btn.disabled=false});
    return;
  }
  requestAnimationFrame(()=>note.textContent="Thanks! Sending isn't connected yet, so nothing was sent.");
}));

// Send feedback: one small form on every page, opened by the footer link "Send feedback", any [data-feedback] button
// or the #feedback address. Messages go to Admin → Feedback.
function sendFeedback(body){
  if(window.CJB?.api)return CJB.api.post('/api/feedback',body);
  return fetch('/api/feedback',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
    .then(async r=>{if(!r.ok)throw new Error((await r.json().catch(()=>({}))).error||"Your feedback couldn't be sent. Please try again.");return r.json()});
}
// mode 'report': "Report a problem" from the Help menu (the same form, with a choice of problem).
function openFeedback(mode){
  let d=$('#fb-dlg');
  if(!d){
    const stars=[1,2,3,4,5].map(n=>`<label class="fb-star"><input type="radio" name="rating" value="${n}"><span aria-hidden="true">★</span><span class="sr-only">${n} out of 5</span></label>`).join('');
    document.body.insertAdjacentHTML('beforeend',`<dialog id="fb-dlg" class="fb-dlg" aria-labelledby="fb-h"><form class="fb-form" novalidate>
<h2 id="fb-h">Send us feedback</h2><p class="fb-sub">Tell us what works, what doesn't, or what you'd like to see. We read every message.</p>
<div class="fb-report" hidden><label for="fb-what">What is wrong?</label><select id="fb-what" name="what" class="field"><option value="bug">Something on the site isn't working</option><option value="scam">A job, employer or profile looks fake or unsafe</option><option value="content">Wrong or out-of-date information</option><option value="other">Something else</option></select></div>
<fieldset class="fb-rate"><legend>How is SkiledJob so far? <span class="fb-opt">(optional)</span></legend><div class="fb-stars">${stars}</div></fieldset>
<label for="fb-msg">Your feedback</label><textarea id="fb-msg" name="message" rows="5" maxlength="4000"></textarea>
<label for="fb-email">Email <span class="fb-opt">(optional, if you'd like an answer)</span></label><input id="fb-email" name="email" type="email" autocomplete="email" maxlength="254">
<label class="fb-consent"><input type="checkbox" name="mayPublish"><span>SkiledJob may show my feedback on the site. <span class="fb-opt">Only your words and stars, with your first name at most. Never your email.</span></span></label>
<input class="fb-hp" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">
<p class="fb-err" role="alert" hidden></p>
<div class="fb-actions"><button type="button" class="btn line" data-fb-close>Cancel</button><button type="submit" class="btn main">Send feedback</button></div></form>
<div class="fb-done" hidden><h2>Thank you!</h2><p>Your feedback was sent to the SkiledJob team.</p><button type="button" class="btn main" data-fb-close>Close</button></div></dialog>`);
    d=$('#fb-dlg');const form=$('.fb-form',d),err=$('.fb-err',d),done=$('.fb-done',d);
    d.addEventListener('click',e=>{if(e.target===d||e.target.closest('[data-fb-close]'))d.close()});
    form.addEventListener('submit',e=>{
      e.preventDefault();err.hidden=true;
      const msg=form.elements.message.value.trim();
      if(msg.length<3){err.textContent='Write a few words first.';err.hidden=false;form.elements.message.focus();return}
      const btn=$('button[type=submit]',form);btn.disabled=true;
      const report=d.dataset.mode==='report',what=form.elements.what;
      sendFeedback({kind:report?(what.value==='scam'?'safety':'other'):'feedback',rating:report?null:(Number(form.elements.rating.value)||null),
        message:report?`[Report: ${what.selectedOptions[0].textContent}] ${msg}`:msg,email:form.elements.email.value.trim()||null,mayPublish:!report&&form.elements.mayPublish.checked,website:form.elements.website.value,page:location.pathname})
        .then(()=>{form.hidden=true;done.hidden=false;form.reset();$('button',done).focus()})
        .catch(x=>{err.textContent=x.message||"Your feedback couldn't be sent. Please try again.";err.hidden=false})
        .finally(()=>{btn.disabled=false});
    });
    d.addEventListener('close',()=>{form.hidden=false;done.hidden=true;err.hidden=true});
  }
  const report=mode==='report';d.dataset.mode=report?'report':'';
  $('#fb-h',d).textContent=report?'Report a problem':'Send us feedback';
  $('.fb-sub',d).textContent=report?"Tell us what went wrong and where. If you're in danger, call 911 first.":"Tell us what works, what doesn't, or what you'd like to see. We read every message.";
  $('.fb-report',d).hidden=!report;$('.fb-rate',d).hidden=report;$('.fb-consent',d).hidden=report;
  $('label[for=fb-msg]',d).textContent=report?'What happened?':'Your feedback';
  $('.fb-form button[type=submit]',d).textContent=report?'Send report':'Send feedback';
  $('.fb-done p',d).textContent=report?'Your report was sent to the SkiledJob team. Thank you for helping keep the site safe.':'Your feedback was sent to the SkiledJob team.';
  if(!d.open)d.showModal();$('#fb-msg').focus();
}
document.addEventListener('click',e=>{const t=e.target.closest('[data-feedback]');if(t){e.preventDefault();openFeedback()}});
// Top menu "Help" and "More": one open at a time; closed by a click elsewhere or Escape. On phones (inside the ☰ menu)
// they start closed and open like an accordion, one at a time, so the menu stays short.
{
  const menus=[...document.querySelectorAll('.top .nav-more')],narrow=matchMedia('(max-width:860px)');
  const closeAll=except=>menus.forEach(m=>{if(m!==except)m.open=false});
  const fit=()=>menus.forEach(m=>{m.open=false});
  fit();narrow.addEventListener?.('change',fit);
  menus.forEach(m=>m.addEventListener('toggle',()=>{if(m.open)closeAll(m)}));
  document.addEventListener('click',e=>{if(!narrow.matches&&!e.target.closest('.top .nav-more'))closeAll()});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&menus.some(m=>m.open&&!narrow.matches)){const o=menus.find(m=>m.open);closeAll();o?.querySelector('summary')?.focus()}});
  document.addEventListener('click',e=>{
    const r=e.target.closest('[data-report]');
    if(r){e.preventDefault();closeAll();document.querySelector('.top')?.classList.remove('menu');openFeedback('report');return}
    // "Step-by-step guide": on the dashboard it starts at once; elsewhere a member goes to the dashboard, which starts it,
    // and a visitor (not signed in) gets the visitors' guide here: what the site is and how to join (js/visit-guide.js).
    const g=e.target.closest('[data-guide]');
    if(!g)return;
    e.preventDefault();closeAll();document.querySelector('.top')?.classList.remove('menu');
    document.querySelectorAll('.hp-dd-menu').forEach(m=>{m.hidden=true});document.querySelectorAll('.hp-dd-btn').forEach(b=>b.setAttribute('aria-expanded','false'));
    if(window.SJStartGuide){window.SJStartGuide();return}
    startGuide(g.closest('.hp-dd')?.querySelector('.hp-dd-btn')||g);
  });
}
function startGuide(back){
  (window.CJB?.me?CJB.me():Promise.resolve(null)).then(u=>{
    if(u){location.href='/dashboard?guide=1';return}
    if(window.SJVisitGuide){SJVisitGuide.start(back);return}
    const s=document.createElement('script');s.src='/js/visit-guide.js?v=2';s.onload=()=>window.SJVisitGuide?.start(back);document.head.append(s);
  });
}
{const help=$('.site-foot a[href="/help"]');if(help&&!$('.site-foot [data-feedback]'))help.insertAdjacentHTML('afterend','<a href="#feedback" data-feedback>Send feedback</a>')}
if(location.hash==='#feedback')openFeedback();

// Cost of care calculator.
const calc=$('#calc');
if(calc){
  const money=n=>n.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0});
  const run=()=>{
    const [r,h,w]=['#c-rate','#c-hours','#c-weeks'].map(s=>+$(s).value), ok=r>0&&h>0&&h<=168&&w>0&&w<=52;
    $('#c-err').textContent=ok?'':'Enter a rate above $0, 1-168 hours and 1-52 weeks.';
    const y=r*h*w;$('#r-week').textContent=ok?money(r*h):'-';$('#r-month').textContent=ok?money(y/12):'-';$('#r-year').textContent=ok?money(y):'-';
  };
  $('#c-type').addEventListener('change',e=>{$('#c-rate').value=e.target.selectedOptions[0].dataset.rate;run()});
  calc.addEventListener('input',run);calc.addEventListener('submit',e=>e.preventDefault());run();
}

// Caregiver directory filter.
const chips=$$('.chip[data-filter]');
chips.forEach(c=>c.addEventListener('click',()=>{
  const t=c.dataset.filter;chips.forEach(x=>x.setAttribute('aria-pressed',x===c));
  const pros=$$('.pro');pros.forEach(p=>p.hidden=!!t&&p.dataset.type!==t);
  $('#dir-empty').hidden=pros.some(p=>!p.hidden);
}));
$$('[data-later]').forEach(b=>b.addEventListener('click',()=>{const n=$('#'+b.dataset.note);n.textContent='';requestAnimationFrame(()=>n.textContent=b.dataset.later)}));

// Questions for people who need care. Edit the wording and order here.
const zip={key:'zip',kind:'zip',title:'Where do you need care?',label:'ZIP code'};
const rooms={key:'rooms',kind:'count',title:'How many bedrooms and bathrooms are there?',label:'Rooms',counts:[['bedrooms','Bedrooms',0,10],['bathrooms','Bathrooms',1,10]]};
const help=special=>({key:'help',kind:'many',title:'What kind of help are you looking for?',label:'Help needed',options:[['Household tasks','Errands, housekeeping and meal prep.'],['Personal care','Bathing, dressing and feeding.'],['Companionship','Sharing hobbies and lending an ear.'],['Transportation','Trips to appointments and errands.'],['Specialized care',special],['Mobility assistance','Lift, transfers, physical activity, etc.']]});
const CARE={
  'child-care':['Child care',[zip]],
  'senior-care':['Senior care',[
    {key:'setting',kind:'one',banner:'Find senior care close to home',title:'What type of care are you interested in?',label:'Type of care',options:[['In-home care'],['Senior living community'],['I am not sure yet']]},
    help('Memory care, use of special equipment.'),
    {key:'who',kind:'who',title:"Let's get started by learning more about your senior care needs",label:'Who needs care',options:[['My parent'],['My spouse'],['Myself'],['Other']],ages:["50's","60's","70's","80's","90's",'100 or older']},
    zip]],
  'adult-care':['Adult care',[help('Intellectual disability, memory support.'),zip]],
  'housekeeping':['Housekeeping',[
    {key:'cleaning',kind:'one',title:'What type of cleaning are you interested in?',label:'Cleaning',options:[['Standard',"Maintains your home's cleanliness with the type of cleaning you do daily or weekly."],['Deep','A thorough and more rigorous cleaning you do a few times a year.'],['Move out','A deep clean of the entire house, including carpets and all surfaces.']]},
    {key:'size',kind:'one',title:'What size is the area that needs cleaning?',label:'Area size',options:[['Small','Up to 1,500 square feet'],['Medium','1,501-3,000 square feet'],['Large','Greater than 3,000 square feet']]},
    rooms,
    {...zip,title:'Where is the home?'}]],
  'pet-care':['Pet care',[{key:'when',kind:'one',title:'When do you need pet care?',label:'Start',options:[['Right now'],['Within a week'],['In 1-2 months'],['Just browsing']]},zip]],
  'tutoring':['Tutoring',[{key:'level',kind:'one',title:'What level is this for?',label:'Level',options:[['Adult'],['College'],['High school'],['Middle school'],['Elementary']]},zip]]
};
// Questions for people who want a care job: the same steps, asked the other way round.
const work={...zip,title:'Where do you want to work?'};
const JOBS={
  'child-care':['Child care',[work]],
  'adult-senior-care':['Adult & senior care',[
    {key:'setting',kind:'one',banner:'Find care work close to home',title:'Where would you like to work?',label:'Place of work',options:[['In-home care'],['Senior living community'],['I am not sure yet']]},
    {...help('Memory care, intellectual disability, use of special equipment.'),title:'What kind of help can you offer?',label:'Help you offer'},
    {key:'who',kind:'one',title:'Who would you like to care for?',label:'You care for',options:[['Seniors'],['Adults'],['Both']]},
    work]],
  'housekeeping':['Housekeeping',[
    {...CARE.housekeeping[1][0],kind:'many',title:'What types of cleaning do you do?',options:[['Standard','Regular cleaning, the kind done daily or weekly.'],['Deep','A thorough and more rigorous cleaning, done a few times a year.'],['Move out','A deep clean of the entire house, including carpets and all surfaces.']]},
    {...CARE.housekeeping[1][1],kind:'many',title:'What size homes would you clean?',label:'Home size'},
    {...rooms,title:'How many bedrooms and bathrooms can you clean in one visit?',label:'Rooms per visit'},
    work]],
  'pet-care':['Pet care',[{...CARE['pet-care'][1][0],title:'When can you start pet care work?'},work]],
  'tutoring':['Tutoring',[{...CARE.tutoring[1][0],kind:'many',title:'What levels do you teach?',label:'Levels'},work]],
  'dishwashing':['Dishwashing',[{key:'shifts',kind:'many',title:'Which shifts can you work?',label:'Shifts',options:[['Mornings','6am to 12pm'],['Afternoons','12pm to 5pm'],['Evenings','5pm to 10pm'],['Overnight','10pm to 6am']]},{...work,title:'Where do you want to wash dishes?'}]]
};
const KINDS={care:[CARE,'Care needed','care type'],jobs:[JOBS,'Job wanted','job type']};
const answers={}; // kept in memory only: nothing is sent or stored
const done=(s,a)=>{const v=a[s.key];return s.kind==='many'?!!v?.length:s.kind==='who'?!!(v&&a.age):s.kind==='count'?s.counts.every(([k])=>Number.isInteger(a[k])):s.kind==='zip'?/^\d{5}$/.test(v||''):!!v};
const say=(s,a)=>s.kind==='many'?a[s.key].join(', '):s.kind==='who'?`${a.who}, ${a.age}`:s.kind==='count'?s.counts.map(([k,t])=>`${t}: ${a[k]}`).join(', '):String(a[s.key]);
const roots=$$('[data-flow]');
function drawOne(root){
  const kind=root.dataset.flow, [FLOWS,sumLabel,typeLabel]=KINDS[kind], base=root.dataset.base, one=base.startsWith('#');
  const link=k=>one?`${base}-${k}`:`#${k}`, start=one?base:'#', box=$('.flow',root);
  let h=location.hash.slice(1);
  if(one)h=h.startsWith(base.slice(1)+'-')?h.slice(base.length):'';
  const m=h.match(/^([a-z-]+?)(?:-(\d+))?$/), id=m&&FLOWS[m[1]]?m[1]:null;
  $('.pick',root).hidden=!!id;box.hidden=!id;box.innerHTML='';if(!id)return;
  const [name,steps]=FLOWS[id], a=answers[kind==='care'?id:kind+':'+id]??={};
  // Never open a step before the ones it follows are answered.
  let n=Math.max(1,+(m[2]||1));const gap=steps.findIndex(s=>!done(s,a));
  n=Math.min(n,gap<0?steps.length+1:gap+1);
  const s=steps[n-1], total=steps.length;
  const back=`<a class="back" href="${n===1?start:link(id+'-'+(n-1))}">Back</a>`;
  if(!s){
    box.innerHTML=`<div class="prog">${back}<span>${name}</span></div><h1 tabindex="-1">Check your answers</h1><dl class="sum"><div><dt>${sumLabel}</dt><dd>${name}</dd><a href="${start}">Change<i> ${typeLabel}</i></a></div>${steps.map((x,i)=>`<div><dt>${x.label}</dt><dd>${say(x,a)}</dd><a href="${link(id+'-'+(i+1))}">Change<i> ${x.label}</i></a></div>`).join('')}</dl><a class="btn main" id="${kind}-create" href="/signup?role=${kind==='care'?'employer':'caregiver'}">Create my account</a><p class="fine">Next, you'll create an account. We'll use your type of care and ZIP code to set it up.</p>`;
    // Hand the answers to the sign-up page (kept in this browser tab only).
    $(`#${kind}-create`,box).addEventListener('click',()=>{
      const careType=id==='adult-senior-care'?'senior-care':id;
      sessionStorage.setItem('cjb_onboarding',JSON.stringify({role:kind==='care'?'employer':'caregiver',careType,zip:a.zip,answers:a}));
    });
    return;
  }
  const opts=()=>s.options.map(([t,d],i)=>{const on=s.kind==='many'?a[s.key]?.includes(t):a[s.key]===t;return `<label class="choice${s.kind==='many'?' many':''}"><input type="${s.kind==='many'?'checkbox':'radio'}" name="${s.key}" id="${kind}-${id}-${s.key}-${i}" value="${t}"${on?' checked':''}><span><b>${t}</b>${d?`<small>${d}</small>`:''}</span></label>`}).join('');
  const body={
    one:()=>`<fieldset aria-labelledby="${kind}-q">${opts()}</fieldset>`,
    many:()=>`<fieldset aria-labelledby="${kind}-q">${opts()}</fieldset>`,
    who:()=>`<fieldset><legend>Who needs care?</legend>${opts()}</fieldset><label class="lab" for="${kind}-age">How old are they?</label><select id="${kind}-age"><option value="">Select age</option>${s.ages.map(x=>`<option${a.age===x?' selected':''}>${x}</option>`).join('')}</select>`,
    count:()=>`<div class="counts">${s.counts.map(([k,t])=>`<div role="group" aria-label="${t}"><b>${t}</b><button type="button" data-k="${k}" data-by="-1" aria-label="Fewer ${k}"></button><output data-n="${k}">${a[k]??=2}</output><button type="button" class="plus" data-k="${k}" data-by="1" aria-label="More ${k}"></button></div>`).join('')}</div>`,
    zip:()=>`<label class="lab" for="${kind}-zip">ZIP code</label><input class="field" id="${kind}-zip" inputmode="numeric" maxlength="5" autocomplete="postal-code" aria-describedby="${kind}-err" value="${a.zip||''}">`
  }[s.kind]();
  // A photo banner opens every flow, and any step that names its own banner text.
  const banner=s.banner||(n===1?(kind==='care'?`Find ${name.toLowerCase()} close to home`:`Find ${name.toLowerCase()} work close to home`):'');
  box.innerHTML=`<div class="prog">${back}<span>${name}</span><span>Step ${n} of ${total}</span></div><div class="track"><i style="width:${n/total*100}%"></i></div>${banner?`<div class="banner"><img src="images/flow-${kind}-${id}.jpg" alt="" width="1200" height="500" decoding="async"><strong>${banner}</strong></div>`:''}<form novalidate><h1 id="${kind}-q" tabindex="-1">${s.title}</h1>${body}<p class="err" id="${kind}-err" role="alert"></p><button class="btn main next">Next</button></form>`;
  const f=$('form',box), next=$('.next',f);
  const read=()=>{
    if(s.kind==='zip')a.zip=$('.field',f).value.trim();
    else if(s.options){const v=$$('input:checked',f).map(x=>x.value);a[s.key]=s.kind==='many'?v:v[0]}
    if(s.kind==='who'){a.age=$('select',f).value;$('.lab',f).textContent=a.who==='Myself'?'How old are you?':'How old are they?'}
    if(s.options)next.disabled=!done(s,a);
  };
  read();f.addEventListener('input',()=>{read();$('.err',f).textContent=''});
  if(s.kind==='count'){
    const limit=()=>s.counts.forEach(([k,,min,max])=>$$(`[data-k=${k}]`,f).forEach(b=>b.disabled=+b.dataset.by<0?a[k]<=min:a[k]>=max));
    $$('[data-by]',f).forEach(b=>b.addEventListener('click',()=>{const k=b.dataset.k;a[k]+=+b.dataset.by;$(`[data-n=${k}]`,f).textContent=a[k];limit()}));
    limit();
  }
  f.addEventListener('submit',e=>{
    e.preventDefault();read();
    if(!done(s,a)){$('.err',f).textContent='Enter a 5-digit ZIP code.';$('.field',f)?.focus();return}
    location.hash=link(id+'-'+(n+1));
  });
}
const draw=()=>roots.forEach(drawOne);
addEventListener('hashchange',()=>{if(!roots.length)return;draw();scrollTo(0,0);roots.forEach(x=>{if(!x.closest('[hidden]'))$('section:not([hidden]) h1',x).focus({preventScroll:true})})});
draw();
}
// Site traffic for the admin dashboard: page views and clicks on links and buttons (their labels only, never what is typed).
(()=>{if(!navigator.sendBeacon||!window.Blob)return;let v;try{v=localStorage.getItem('cjb_vid');if(!v){v=(crypto.randomUUID?crypto.randomUUID():Math.random().toString(36).slice(2)+Date.now().toString(36));localStorage.setItem('cjb_vid',v)}}catch{v='s'+Math.random().toString(36).slice(2)+Date.now().toString(36)}
const q=[],here=()=>location.pathname+(location.hash.length<40?location.hash:'');
const send=()=>{while(q.length)navigator.sendBeacon('/api/track',new Blob([JSON.stringify({visitor:v,events:q.splice(0,25)})],{type:'application/json'}))};
let ref=null;try{const r=new URL(document.referrer);if(r.origin!==location.origin)ref=r.origin+r.pathname}catch{}
q.push({kind:'view',path:here(),referrer:ref});
addEventListener('hashchange',()=>q.push({kind:'view',path:here()}));
document.addEventListener('click',e=>{const el=e.target.closest&&e.target.closest('a,button,summary,[role=button],[role=tab]');if(!el)return;
const label=(el.getAttribute('aria-label')||el.textContent||'').replace(/\s+/g,' ').trim().slice(0,80)||el.tagName.toLowerCase();
const href=el.tagName==='A'?(el.getAttribute('href')||'').split('?')[0].slice(0,100):'';
q.push({kind:'click',path:here(),target:href&&!/^javascript:/i.test(href)?label+' → '+href:label});if(q.length>=10)send()},true);
addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')send()});addEventListener('pagehide',send);setInterval(send,15000)})();

// Home hero: 15-second background video (a city at night), 720p on small screens and 1080p on larger ones. Not loaded
// when the visitor prefers reduced motion or saves data; the still poster shows instead. A visible button pauses it.
(()=>{
  const v=document.getElementById('hero-video'),btn=document.getElementById('hero-pause');if(!v)return;
  const still=matchMedia('(prefers-reduced-motion: reduce)').matches||navigator.connection?.saveData;
  if(still||!v.canPlayType('video/mp4'))return;
  v.src=(v.dataset.srcSmall&&Math.max(screen.width,screen.height)*Math.min(devicePixelRatio||1,2)<1500)?v.dataset.srcSmall:v.dataset.src;v.preload='auto';
  v.play().then(()=>{v.classList.add('on');btn.hidden=false}).catch(()=>{});
  btn.addEventListener('click',()=>{
    const pause=!v.paused;pause?v.pause():v.play();
    btn.setAttribute('aria-pressed',String(pause));btn.querySelector('span').textContent=pause?'Play video':'Pause video';
    btn.querySelector('path').setAttribute('d',pause?'M8 5l11 7-11 7z':'M8 5v14M16 5v14');
  });
})();

// The header stays on screen; on public pages it turns into a solid bar once the page scrolls.
(()=>{
  const top=document.querySelector('header.top');
  if(!top||document.body.classList.contains('acct'))return;
  const sync=()=>top.classList.toggle('solid',scrollY>8);
  addEventListener('scroll',sync,{passive:true});requestAnimationFrame(sync);
})();

// Home hero: a slowly moving wall of member photos (used with each member's permission). Columns drift up and down;
// a visible button pauses the motion, and visitors who prefer reduced motion see it still (CSS).
(()=>{
  const wall=document.getElementById('member-wall'),btn=document.getElementById('wall-pause');if(!wall)return;
  // What these members do on SkiledJob (they browse jobs and have sent feedback). No names, quotes or job titles.
  const ACTS=[['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5','Searching jobs'],['M4 5h16v11H8l-4 4z','Sent feedback'],['M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z','Viewing a job']];
  const N=8,w=innerWidth,cols=w<560?3:w<1000?4:w<1600?6:7;
  for(let c=0;c<cols;c++){
    const col=document.createElement('div');col.className='mw-col'+(c%2?' down':'');
    const track=document.createElement('div');track.className='mw-track';
    track.style.setProperty('--dur',`${60+(c*13)%35}s`);track.style.setProperty('--delay',`-${(c*17)%50}s`);
    const order=Array.from({length:N},(_,i)=>(i*3+c*5)%N+1);
    for(const [k,n] of [...order,...order].entries()){
      const fig=document.createElement('figure');fig.className='mw-card';
      const img=new Image();img.src=`images/members/member-${n}.jpg`;img.alt='';img.decoding='async';
      const [icon,label]=ACTS[(n+k)%ACTS.length];const cap=document.createElement('figcaption');
      cap.innerHTML=`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icon}"/></svg>${label}`;
      fig.append(img,cap);track.append(fig);
    }
    col.append(track);wall.append(col);
  }
  if(btn&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
    btn.hidden=false;
    btn.addEventListener('click',()=>{
      const pause=!wall.classList.contains('paused');wall.classList.toggle('paused',pause);
      btn.setAttribute('aria-pressed',String(pause));btn.querySelector('span').textContent=pause?'Play motion':'Pause motion';
      btn.querySelector('path').setAttribute('d',pause?'M8 5l11 7-11 7z':'M8 5v14M16 5v14');
    });
  }
})();

/* Home garden hero: load the slideshow photos after the page has loaded, then start it */
(() => {
  const box = document.getElementById('hero-slides');
  if (!box || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const start = () => {
    const imgs = [...box.querySelectorAll('img[data-src]')];
    let left = imgs.length;
    imgs.forEach((img) => {
      img.onload = img.onerror = () => { if (--left === 0) box.classList.add('on'); };
      img.src = img.dataset.src;
    });
  };
  if (document.readyState === 'complete') start(); else addEventListener('load', start, { once: true });
})();

// Home: the poem under the search shows one verse at a time and moves to the next every 7 seconds.
(() => {
  const box = document.getElementById('hero-poem'); if (!box) return;
  const st = [...box.querySelectorAll('.hero-stanza')]; if (st.length < 2) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  let i = 0;
  setInterval(() => {
    if (document.hidden) return;
    st[i].classList.remove('on'); st[i].setAttribute('aria-hidden', 'true');
    i = (i + 1) % st.length;
    st[i].classList.add('on'); st[i].removeAttribute('aria-hidden');
  }, 7000);
})();

// Footer on phones: each link group (Find work, For employers, ...) is a row that opens with a tap (styles.css).
// On computers the groups stay open and the button looks like the plain heading.
document.querySelectorAll('.site-foot .foot-cols > div > h3').forEach(h => {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'foot-tog'; b.textContent = h.textContent; b.setAttribute('aria-expanded', 'false');
  h.textContent = ''; h.append(b);
  b.addEventListener('click', () => b.setAttribute('aria-expanded', String(h.parentElement.classList.toggle('open'))));
});

// The next page is fetched as soon as a visitor points at its link (or touches it), so it opens almost at once.
// Only plain links to this site's own pages; nothing for visitors who ask their browser to save data.
(()=>{
  const link=document.createElement('link'),net=navigator.connection;
  if(!link.relList?.supports?.('prefetch')||net?.saveData||/2g/.test(net?.effectiveType||''))return;
  const done=new Set();let timer;
  const page=e=>{
    const a=e.target.closest?.('a[href]');
    if(!a||a.origin!==location.origin||a.target==='_blank'||a.hasAttribute('download')||a.pathname===location.pathname)return null;
    return /^\/(api|media|images)\/|\.[a-z0-9]+$/i.test(a.pathname)?null:a.pathname+a.search;
  };
  const get=url=>{if(done.has(url)||done.size>=20)return;done.add(url);document.head.append(Object.assign(document.createElement('link'),{rel:'prefetch',href:url}))};
  addEventListener('pointerover',e=>{clearTimeout(timer);const url=e.pointerType==='mouse'&&page(e);if(url)timer=setTimeout(get,65,url)},{passive:true});
  addEventListener('touchstart',e=>{const url=page(e);if(url)get(url)},{passive:true});
})();
