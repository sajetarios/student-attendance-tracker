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
