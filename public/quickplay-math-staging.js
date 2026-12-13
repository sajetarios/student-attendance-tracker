/* Safe offline math notation: a restricted inline TeX subset to native MathML.
   AI-generated lesson text is escaped and never used as browser HTML. */
(function(){
'use strict';
if(window.AttendigoQuizMath)return;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;','\'':'&#39;'}[c]));
const symbols={times:'×',cdot:'·',div:'÷',pm:'±',leq:'≤',geq:'≥',neq:'≠',pi:'π',theta:'θ',alpha:'α',
 beta:'β',Delta:'Δ',infty:'∞',degree:'°',sqrt:'√',left:'',right:'',quad:' '};
function mathText(original){
 const str=String(original??'').slice(0,300);
 let i=0;
 const mrow=s=>'<mrow>'+s+'</mrow>';
 const tok=v=>{
  if(/^[0-9]+(\.[0-9]+)?$/.test(v))return '<mn>'+esc(v)+'</mn>';
  if(/^[a-zA-Z]+$/.test(v))return '<mi>'+esc(v)+'</mi>';
  return '<mo>'+esc(v)+'</mo>';
 };
 function seq(stop){
  const nodes=[];
  let iterations=0;
  while(i<str.length&&iterations++<350){
   const ch=str[i];
   if(stop==='}'&&ch==='}'){i++;break;}
   if(ch==='{'){i++;nodes.push(mrow(seq('}')));continue;}
   if(ch==='}'){i++;continue;}
   if(ch==='\\'){
    i++;
    const m=/^[a-zA-Z]+/.exec(str.slice(i));
    const cmd=m?m[0]:str[i]||'';
    i+=cmd.length;
    if(cmd==='frac'){
     const num=str[i]==='{'?(i++,seq('}')):tok(str[i++]||'');
     const den=str[i]==='{'?(i++,seq('}')):tok(str[i++]||'');
     nodes.push('<mfrac>'+mrow(num)+mrow(den)+'</mfrac>');
    }else if(cmd==='sqrt'){
     const val=str[i]==='{'?(i++,seq('}')):tok(str[i++]||'');
     nodes.push('<msqrt>'+mrow(val)+'</msqrt>');
    }else nodes.push(tok(symbols[cmd]??cmd));
    continue;
   }
   if((ch==='^'||ch==='_')&&nodes.length){
    i++;let scr;
    if(str[i]==='{'){i++;scr=seq('}');}
    else{scr=tok(str[i]||'');i++;}
    const base=nodes.pop(),tag=ch==='^'?'msup':'msub';
    nodes.push('<'+tag+'>'+mrow(base)+mrow(scr)+'</'+tag+'>');
    continue;
   }
   if(/\s/.test(ch)){i++;continue;}
   const segment=/^[0-9]+(?:\.[0-9]+)?/.exec(str.slice(i))||/^[a-zA-Z]+/.exec(str.slice(i));
   if(segment){nodes.push(tok(segment[0]));i+=segment[0].length;}
   else{nodes.push(tok(ch));i++;}
  }
  return nodes.join('');
 }
 return '<math xmlns="http://www.w3.org/1998/Math/MathML" display="inline" aria-label="'+esc(str)+'">'+mrow(seq(null))+'</math>';
}
function format(value){
 const str=String(value??'');
 const expression=/(\$[^$\n]{1,300}\$|\\\([^\n]{1,300}\\\))/g;
 let last=0,out='',m;
 while((m=expression.exec(str))){
  out+=esc(str.slice(last,m.index));
  const wrapped=m[0],formula=wrapped.startsWith('$')?wrapped.slice(1,-1):wrapped.slice(2,-2);
  out+=mathText(formula);last=m.index+wrapped.length;
 }
 return out+esc(str.slice(last));
}
window.AttendigoQuizMath={format};
})();
