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

// Home page: a Google map of the visitor's area. First the approximate area from their IP address (estimated by
// the host, no prompt); "Use my exact location" then asks the browser for the device's position.
const gmap=$('#gmap');
if(gmap){
  const line=$('#geo-line'),care=$('#geo-care'),jobs=$('#geo-jobs'),note=$('#geo-note'),exact=$('#geo-exact');
  const place=(g,lat,lng,zoom,how)=>{
    const name=g.city+', '+g.state,near='&lat='+lat+'&lng='+lng+'&zip='+encodeURIComponent(g.zip);
    gmap.src='https://www.google.com/maps?q='+lat+','+lng+'&z='+zoom+'&output=embed';
    gmap.title='Map of '+name;
    line.textContent="You're near ";const b=document.createElement('b');b.textContent=name;line.append(b);
    care.href='search.html?type=caregivers'+near;care.textContent='Find care near '+g.city;
    jobs.href='search.html?type=jobs'+near;jobs.textContent='Find jobs near '+g.city;
    note.firstChild.textContent=how;
  };
  fetch('/api/geo/ip',{credentials:'same-origin'}).then(r=>r.ok?r.json():null).then(g=>{
    if(g?.found&&!exact.dataset.used)place(g,g.lat,g.lng,11,'The map shows your approximate area, from your internet connection. Your location isn\'t saved. ');
  }).catch(()=>{});
  if(!navigator.geolocation)exact.hidden=true;
  exact.addEventListener('click',()=>{
    exact.disabled=true;exact.textContent='Finding you...';
    navigator.geolocation.getCurrentPosition(async pos=>{
      // About 100 m is precise enough to search nearby, and keeps the exact spot out of links.
      const lat=+pos.coords.latitude.toFixed(3),lng=+pos.coords.longitude.toFixed(3);
      exact.dataset.used='1';
      let g=null;try{g=await (await fetch('/api/geo/near?lat='+lat+'&lng='+lng,{credentials:'same-origin'})).json()}catch{}
      if(g?.found)place(g,lat,lng,14,'The map shows the location your device shared. It isn\'t saved. ');
      else{gmap.src='https://www.google.com/maps?q='+lat+','+lng+'&z=14&output=embed';line.textContent='Showing your location. Care Job Board covers the United States.'}
      exact.textContent='Location updated';
    },err=>{
      exact.disabled=false;exact.textContent='Use my exact location';
      line.textContent=err.code===1?'Location access is turned off for this site. Showing your approximate area instead.':"We couldn't get your location. Showing your approximate area instead.";
    },{enableHighAccuracy:true,timeout:15000,maximumAge:60000});
  });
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
  requestAnimationFrame(()=>note.textContent="Thanks! Sending isn't connected yet, so nothing was sent.");
}));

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
  'tutoring':['Tutoring',[{...CARE.tutoring[1][0],kind:'many',title:'What levels do you teach?',label:'Levels'},work]]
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
    box.innerHTML=`<div class="prog">${back}<span>${name}</span></div><h1 tabindex="-1">Check your answers</h1><dl class="sum"><div><dt>${sumLabel}</dt><dd>${name}</dd><a href="${start}">Change<i> ${typeLabel}</i></a></div>${steps.map((x,i)=>`<div><dt>${x.label}</dt><dd>${say(x,a)}</dd><a href="${link(id+'-'+(i+1))}">Change<i> ${x.label}</i></a></div>`).join('')}</dl><a class="btn main" id="${kind}-create" href="signup.html?role=${kind==='care'?'employer':'caregiver'}">Create my account</a><p class="fine">Next, you'll create an account. We'll use your type of care and ZIP code to set it up.</p>`;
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
