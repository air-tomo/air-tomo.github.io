// node clips.js env.f32 -> JSON clips [{start,end,hits,on,kind}]
const fs=require('fs');const D=require(require('path').join(__dirname,'..','..','..','cut','detect.js'));
const b=fs.readFileSync(process.argv[2]);const env=new Float32Array(b.buffer,b.byteOffset,b.length/4);
const r=D.tennisClips(D.prepare(env),Object.assign({},D.TENNIS));
const C=r.clips.map(c=>({start:c.start,end:c.end,hits:c.hits,at:c.at,on:c.on!==false,kind:c.kind||'point',label:c.label}));
// app-level serve practice rule (same as app.js applyPractice)
let i=0;while(i<C.length){let j=i;while(j<C.length&&(C[j].hits||0)<=2&&(j===i||C[j].start-C[j-1].start<=30))j++;const run=C.slice(i,j);if(run.length>=5&&run.filter(c=>c.hits===1).length>=4)run.forEach(c=>{c.on=false;c.kind='practice'});i=Math.max(j,i+1);}
if(r.kind)C.forEach(c=>{});
console.log(JSON.stringify({clips:C,videoKind:r.videoKind||null}));
