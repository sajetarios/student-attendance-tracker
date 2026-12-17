'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {PNG}=require('pngjs');
const sender=require('../lunch-qr-png');
const reference=require('qrcode');

test('Lunch QR retains every pixel and the full quiet zone at different symbol sizes',async()=>{
  for(const length of [12,48,100,150,175,210,300]){
    const url='https://example.invalid/staff-lunch-checkin.html#id=fixture&token='+'z'.repeat(length)+'&slot=AM_OUT';
    const opts={width:360,margin:2,errorCorrectionLevel:'M'};
    const encoded=await sender.toDataURL(url,opts);
    const actual=PNG.sync.read(Buffer.from(encoded.split(',')[1],'base64'));
    const baseline=PNG.sync.read(await reference.toBuffer(url,opts));
    assert.equal(actual.width,360);
    assert.equal(actual.height,360);
    assert.ok(actual.data.equals(baseline.data));
  }
});

test('Overlapping presenter rotations each receive their own complete symbol',async()=>{
  const opts={width:360,margin:2,errorCorrectionLevel:'M'};
  const urls=Array.from({length:12},(_,i)=>'https://example.invalid/staff-lunch-checkin.html#id='+i+'&token=synthetic-'+i+'&slot=PM_IN');
  const encoded=await Promise.all(urls.map(url=>sender.toDataURL(url,opts)));
  assert.equal(new Set(encoded).size,urls.length);
  for(const [i,url] of urls.entries()){
    const bytes=Buffer.from(encoded[i].split(',')[1],'base64');
    const original=await reference.toBuffer(url,opts);
    assert.ok(PNG.sync.read(bytes).data.equals(PNG.sync.read(original).data));
  }
});
