window.attendigoStaffIdentity.then(user=>{
 if(!['TEACHER','DEPARTMENT_HEAD'].includes(user?.role))return;
 const link=document.createElement('a');
 link.href='/jhs-ecr.html';
 link.className='nav-item';
 link.textContent=user.role==='TEACHER'?'Electronic Class Record':'JHS grading rules';
 document.querySelector('.side-nav')?.append(link);
});
