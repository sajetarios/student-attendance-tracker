window.attendigoStaffIdentity.then(user => {
 'use strict';

 if(user?.role!=='SUPER_ADMIN')return;
 // Load costs independently of chart setup, including when diagnostics fail.
 const health = document.querySelector('[data-platform-tab="reliability"]');
 if (health) {
   // Older portal shells need a mount point. New shells already show the
   // heading and a reload link before either diagnostics script starts.
   let host = health.querySelector('#platformResourceHost');
   if (!host) {
     host = document.createElement('div');
     host.id = 'platformResourceHost';
     health.prepend(host);
   }
   function loadResources() {
     if (host.shadowRoot) return;
     const heading = document.createElement('h3');
     heading.textContent = 'Cost & resources';
     const status = document.createElement('p');
     status.setAttribute('role', 'status');
     status.textContent = 'Loading budget and usage…';
     const card = document.createElement('section');
     card.className = 'surface-card section-card';
     card.append(heading, status);
     host.replaceChildren(card);

     const script = document.createElement('script');
     script.src = '/platform-resources.js?v=5-645';
     const timeout = setTimeout(finish, 15000);
     function finish() {
       clearTimeout(timeout);
       script.onload = script.onerror = null;
       if (host.shadowRoot) return;
       script.remove();
       status.textContent = 'Could not load the budget controls. Check your connection and try again.';
       const retry = document.createElement('button');
       retry.type = 'button';
       retry.className = 'outline-button';
       retry.textContent = 'Retry loading Cost & resources';
       retry.addEventListener('click', loadResources, { once: true });
       card.append(retry);
     }
     script.onerror = finish;
     script.onload = () => window.attendigoStaffIdentity.then(finish);
     document.head.append(script);
   }
   loadResources();
 }
 const directory=document.querySelector('[data-platform-tab="schoolDirectory"]');
 if(!directory)return;
 const card=document.createElement('section');card.className='surface-card section-card';
 const heading=document.createElement('h3');heading.textContent='School usage & subscription health';
 const description=document.createElement('p');description.textContent='Live school and account counts. Last audit activity is not the same as last login. Storage and sync metrics require separate instrumentation.';
 const refresh=document.createElement('button');refresh.type='button';refresh.className='outline-button';refresh.textContent='Refresh school health';
 const holder=document.createElement('div');holder.className='table-scroll';holder.setAttribute('aria-live','polite');
 card.append(heading,description,refresh,holder);directory.prepend(card);
 async function load(){
  refresh.disabled=true;holder.textContent='Loading school health…';
  try{

   const response=await fetch('/api/platform/schools/health',{cache:'no-store',headers:{}});
   const data=await response.json();
   if(!response.ok)throw Error(data.error||'Unable to load school health');
   const table=document.createElement('table'),thead=document.createElement('thead'),tbody=document.createElement('tbody');
   const tr=document.createElement('tr');
   for(const label of ['School','Students','Accounts','Plan','Status','Expires','Last audit activity']){const th=document.createElement('th');th.textContent=label;tr.append(th);}
   thead.append(tr);
   for(const school of data.schools||[]){
    const row=document.createElement('tr');
    const values=[school.schoolName+' · '+school.schoolCode,school.students,school.accounts,school.planName||'Unassigned',school.subscriptionStatus||'Legacy',school.expiresAt?new Date(school.expiresAt).toLocaleDateString('en-PH'):'—',school.lastAuditAt?new Date(school.lastAuditAt).toLocaleString('en-PH'):'—'];
    for(const value of values){const td=document.createElement('td');td.textContent=String(value);row.append(td);}
    tbody.append(row);
   }
   if(!tbody.children.length){const row=document.createElement('tr'),cell=document.createElement('td');cell.colSpan=7;cell.textContent='No schools found.';row.append(cell);tbody.append(row);}
   table.append(thead,tbody);holder.replaceChildren(table);
  }catch(error){holder.textContent=error.message;}
  finally{refresh.disabled=false;}
 }
 refresh.addEventListener('click',load);
 load();
});
