// usage: node score.js <dir>  -- findBounces on the app tracker's output (run.sh) vs TrackNet GT bounces, and on GT positions for the same clips
const fs=require('fs'),O=require(require('path').join(__dirname,'../../../cut/overlay.js'));
const E=process.argv[2],C=JSON.parse(fs.readFileSync(E+'/corners.json')),CA=process.env.HOME+'/.cache/tennis-public/tennis/Dataset/';
for(const src of ['gtpos','tracker'])for(const mode of ['gthits','nohits']){
 let TP=0,FP=0,FN=0,ok=0,n=0,clips=0;
 for(const f of fs.readdirSync(E+'/out').filter(x=>x.endsWith('.track.json')).sort()){
  const [g,c]=f.replace('.track.json','').split('_');const court=O.courtFromCorners(C[g]);clips++;
  const L=fs.readFileSync(`${CA}${g}/${c}/Label.csv`,'utf8').trim().split('\n').slice(1).map(l=>l.split(','));
  const gt=[],hits=[];let track=[];
  L.forEach((r,i)=>{const t=i/30,v=r[1]!=='0'&&r[2]!=='';if(src==='gtpos')track.push(v?[t,+r[2]*1.5,+r[3]*1.5]:[t,null,null]);
   if(r[4]==='2'&&v&&!(gt.length&&t-gt[gt.length-1][0]<0.15))gt.push([t,+r[2]*1.5,+r[3]*1.5]);if(r[4]==='1')hits.push({t,loud:false});});
  if(src==='tracker')track=JSON.parse(fs.readFileSync(E+'/out/'+f)).track;
  const B=O.findBounces(track,court,mode==='nohits'?[]:hits),used=new Set();
  for(const b of B){const k=gt.findIndex((x,j)=>!used.has(j)&&Math.abs(x[0]-b.t)<=0.1);
   if(k<0){FP++;continue;}used.add(k);TP++;const q=O.apply(court.Hinv,gt[k][1],gt[k][2]);n++;if(O.call(q[0],q[1],false)===b.call)ok++;}
  FN+=gt.length-used.size;}
 const P=TP/(TP+FP),R=TP/(TP+FN);
 console.log(src.padEnd(8),mode.padEnd(7),'clips',clips,'TP',TP,'FP',FP,'FN',FN,'P',P.toFixed(2),'R',R.toFixed(2),'F1',(2*P*R/(P+R)).toFixed(2),'IN/OUT agree',(ok/n).toFixed(3),`(${ok}/${n})`);
}
