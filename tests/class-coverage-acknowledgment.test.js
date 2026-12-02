
'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {queueCoverageOffer}=require('../coverage-acknowledgment');
const offer={schoolId:'s',source:'OB',requestId:'r',coverageId:'c',periodId:'p',classDate:'2027-01-05',startTime:'08:00',endTime:'09:00',originalId:'o',substituteId:'t',assignedBy:'h'};
function db(write){const seen=[];return {seen,query:async(sql,args)=>{seen.push({sql,args});return sql.includes('INSERT INTO class_coverage_offers')?{rowCount:write?1:0,rows:[]}:{rowCount:0,rows:[]};}};}
test('coverage request does not change attendance or timetable',async()=>{const c=db(true);assert.equal(await queueCoverageOffer(c,offer),true);const insert=c.seen.find(q=>q.sql.includes('INSERT INTO class_coverage_offers'));assert.match(insert.sql,/clock_timestamp/);assert.match(insert.sql,/status='PENDING'/);assert.match(insert.sql,/ON CONFLICT DO NOTHING/);assert.ok(c.seen.some(q=>q.sql.includes('attendigo_notify')&&q.args.includes('PENDING')));assert.equal(c.seen.some(q=>q.sql.includes('INSERT INTO schedule_day_adjustments')),false);});
test('conflicting, duplicate or expired offer sends no new request',async()=>{const c=db(false);assert.equal(await queueCoverageOffer(c,offer),false);assert.equal(c.seen.some(q=>q.sql.includes('attendigo_notify')),false);});
