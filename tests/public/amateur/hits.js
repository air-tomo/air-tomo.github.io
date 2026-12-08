const fs=require('fs');global.self=global;const D=require('../../../cut/detect.js');const {envOf}=require('./score.js');
const id=process.argv[2];const prep=D.prepare(envOf(id));const h=D.detectHits(prep,D.TENNIS.sensitivity,0.3).times;fs.writeFileSync('lab/'+id+'.hits.json',JSON.stringify(h));console.log(h.length);
