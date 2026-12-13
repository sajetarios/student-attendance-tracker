'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { registerPhotoRoutes, registerPlatformPhotoRoutes } = require('../profile-photo-routes');

const actor = 'b821a5f6-a9c6-46b9-af9a-ebd0eec115c1';
const subject = 'd315b29e-8808-42c4-afb6-1e5d36acae4e';
const png = Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0]).toString('base64');
const photo = { originalMime:'image/png', original:png, cropped:png, thumb:png };
const schoolAuth = { type:'SCHOOL_USER', role:'SCHOOL_ADMIN', schoolId:actor, userId:actor };
const cases = [
  { route:'/api/photos/official/:kind/:id', req:{auth:schoolAuth,params:{kind:'teacher',id:subject},body:photo} },
  { route:'/api/photos/self', req:{auth:schoolAuth,body:photo} },
  { route:'/api/photos/request/student/:studentId', req:{auth:{type:'STUDENT',schoolId:actor,studentId:'synthetic-learner',studentAccountId:actor},params:{studentId:'synthetic-learner'},body:photo} },
  { route:'/api/photos/requests/:requestId/review', req:{auth:schoolAuth,params:{requestId:subject},body:{decision:'REJECTED'}} },
  { route:'/api/platform/profile-photo', req:{auth:{type:'PLATFORM_USER',role:'SUPER_ADMIN',userId:actor},body:photo} }
];

function routeHandler(pool, route) {
  const routes = new Map();
  const app = { get(){}, post(path,...handlers){routes.set(path,handlers.at(-1));} };
  const auth = () => {};
  registerPhotoRoutes(app,pool,{authenticateSchoolClient:auth});
  registerPlatformPhotoRoutes(app,pool,{authenticatePlatform:auth,requirePlatformAdmin:auth});
  return routes.get(route);
}

for (const entry of cases) {
  test(`${entry.route} handles checkout and rollback failures without leaking or reusing a broken client`, async t => {
    const logs = [];
    t.mock.method(console,'error',(...args)=>logs.push(args));
    for (const failure of ['checkout','audit','rollback']) {
      const queries = [], releases = [];
      const secret = 'synthetic-private-value postgres://fixture:secret@example.invalid/database';
      const operationError = Object.assign(new Error(secret),{code:'XX000'});
      const rollbackError = Object.assign(new Error(secret),{code:'08006'});
      const client = {
        async query(sql) {
          queries.push(sql);
          if (/INSERT INTO audit_logs/.test(sql)) throw operationError;
          if (sql === 'ROLLBACK' && failure === 'rollback') throw rollbackError;
          return {rowCount:1,rows:[{status:'PENDING',subject_kind:'STUDENT',subject_id:'synthetic-learner',requested_by_user_id:subject}]};
        },
        release(error) { releases.push(error); }
      };
      const pool = {async connect(){if(failure==='checkout')throw operationError;return client;}};
      const res = {statusCode:200,status(value){this.statusCode=value;return this;},json(value){this.body=value;return this;}};
      await routeHandler(pool,entry.route)({params:{},...entry.req},res);
      assert.equal(res.statusCode,500,failure);
      assert.equal(queries.includes('COMMIT'),false,failure);
      assert.equal(releases.length,failure==='checkout'?0:1,failure);
      if (failure==='checkout') assert.deepEqual(queries,[]);
      else {
        assert.equal(queries.at(-1),'ROLLBACK',failure);
        assert.equal(releases[0],failure==='rollback'?rollbackError:undefined,failure);
        assert.ok(queries.some(sql=>/INSERT INTO audit_logs/.test(sql)),failure);
      }
      assert.doesNotMatch(JSON.stringify([res.body,logs]),/synthetic-private-value|fixture:secret|example\.invalid/);
    }
  });
}
