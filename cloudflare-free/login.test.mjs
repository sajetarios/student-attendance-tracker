import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import routing from '../public/login-routing.js';
const login=fs.readFileSync(new URL('../public/portal-login.js',import.meta.url),'utf8');
function element() {
  return {value:'',style:{},hidden:true,classList:{remove(){},toggle(){},add(){}},
    removeAttribute(){},setAttribute(){},focus(){},querySelector(){return {}},insertAdjacentElement(){},
    addEventListener(name,fn){this[name]=fn}};
}
for(const role of 'TEACHER PRINCIPAL SCHOOL_ADMIN DEPARTMENT_HEAD GATE_KEEPER STUDENT PARENT SUPER_ADMIN'.split(' ')){
  test('simulated second factor and destination for '+role,async()=>{
    const elements=new Map(),storage=new Map(),calls=[],destinations=[];
    const get=id=>{if(!elements.has(id)) elements.set(id,element());return elements.get(id)};
    const location={search:'?switch=1',hash:'',assign:target=>destinations.push(target)};
    const endpoint=role==='SUPER_ADMIN'?'platform':role==='STUDENT'?'student':'school';
    const context={URLSearchParams,URL,location,window:{history:{replaceState(){}},location,AttendanceLoginRouting:routing},
      document:{getElementById:get,createElement:element},
      sessionStorage:{setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
      fetch:async(path,opts)=>{
        calls.push({path,opts});
        return calls.length===1?Response.json({mfaRequired:true},{status:202}):
          Response.json({cookieAuthenticated:true,user:{role,id:'synthetic'}});
      }};
    vm.runInNewContext(login,context);
    get(endpoint+'Mode').click();
    get('schoolCode').value='TEST';get('username').value='synthetic';get('password').value='fixture-only';
    const submit=()=>get('loginForm').submit({preventDefault(){}});
    await submit();
    assert.equal(get('loginFactorGroup').hidden,false);
    assert.equal(destinations.length,0);
    assert.equal(storage.size,0);
    get('loginFactor').value='123456';
    await submit();
    assert.equal(calls.length,2);
    for(const {path,opts} of calls){
      assert.equal(path,'/api/auth/'+endpoint+'/login');
      assert.equal(opts.credentials,'same-origin');
      assert.equal(opts.headers['X-Attendigo-Cookie-Auth'],'1');
      assert.equal(opts.method,'POST');
    }
    assert.equal(JSON.parse(calls[1].opts.body).factor,'123456');
    assert.equal(storage.has('schoolAttendance.accessToken'),false);
    assert.deepEqual(destinations,[({PRINCIPAL:'/principal.html',PARENT:'/parent-portal.html',STUDENT:'/student-portal.html'})[role]||'/portal.html']);
  });
}
